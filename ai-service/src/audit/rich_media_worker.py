"""Post-interview rich media worker (Kafka session.completed / media_ready).

Builds:
  - interview_sentence_chapters via offline word-level Whisper
  - interview_pip_media via FFmpeg PiP stitch (camera audio)

Never runs on the live STT/TTS path — separate consumer group + process.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import signal
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import psycopg2
from kafka import KafkaConsumer as KafkaConsumerClient
from minio import Minio

from audit.pip_stitch import TtsClip, probe_duration_ms, stitch_pip_from_chunks
from audit.voice_integrity import download_minio_object, parse_s3_path
from audit.word_chapters import (
    build_chapters_for_qa,
    compute_question_timeline_offsets,
    transcribe_answer_text_offline,
    wav_duration_ms,
)
from audit.offline_answer_text import (
    mark_offline_attempted,
    maybe_emit_offline_ready,
    write_back_answer_text,
)

logger = logging.getLogger("rich_media_worker")

TOPICS = ["session.completed", "session.media_ready"]
# Dedicated group — does not compete with integrity or live ai-service consumers.
GROUP_ID = "ai-service-rich-media-lowprio"

LATCH_MAX_RETRIES = int(os.environ.get("RICH_MEDIA_LATCH_MAX_RETRIES", "8"))
LATCH_INITIAL_WAIT_SEC = float(os.environ.get("RICH_MEDIA_LATCH_SEC", "8"))


class MediaPendingError(Exception):
    """Retryable: camera/screen chunks not finalized yet — do not Kafka-commit."""


def _ensure_schema(conn) -> None:
    """Idempotent schema for envs that already had Postgres volume initialized."""
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS interview_sentence_chapters (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
                question_index INTEGER NOT NULL DEFAULT 0,
                sentence_index INTEGER NOT NULL DEFAULT 0,
                start_ms INTEGER NOT NULL DEFAULT 0,
                end_ms INTEGER NOT NULL DEFAULT 0,
                sentence_text TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (session_id, question_index, sentence_index)
            );
            CREATE TABLE IF NOT EXISTS interview_pip_media (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
                minio_path VARCHAR(500) NOT NULL,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                status VARCHAR(32) NOT NULL DEFAULT 'ready',
                error_message TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (session_id)
            );
            """
        )
    conn.commit()


def _db_connect():
    return psycopg2.connect(
        host=os.environ.get("DB_HOST", "postgres"),
        port=int(os.environ.get("DB_PORT", "5432")),
        dbname=os.environ.get("DB_NAME", "interview_platform"),
        user=os.environ.get("DB_USER", "interview"),
        password=os.environ.get("DB_PASSWORD", "interview_secret"),
    )


def _commit_message(consumer: KafkaConsumerClient, message: Any) -> None:
    try:
        consumer.commit()
    except Exception as commit_err:  # noqa: BLE001
        logger.error(
            "[Kafka Commit] Failed for rich-media %s:%s@%s: %s",
            getattr(message, "topic", "?"),
            getattr(message, "partition", "?"),
            getattr(message, "offset", "?"),
            commit_err,
        )


def _fetch_tts_clips(conn, session_id: str) -> list[tuple[int, str]]:
    """Return [(start_ms, minio_path), ...] for persisted AI TTS turns."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT start_ms, minio_path
            FROM interview_media
            WHERE session_id = %s
              AND media_type = 'tts'
            ORDER BY start_ms ASC, created_at ASC
            """,
            (session_id,),
        )
        return [(int(r[0] or 0), str(r[1])) for r in cur.fetchall()]


def _fetch_qa_audio(conn, session_id: str) -> list[tuple[int, str]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT question_index, answer_audio_path
            FROM interview_qa
            WHERE session_id = %s
              AND answer_audio_path IS NOT NULL
              AND answer_audio_path <> ''
            ORDER BY question_index ASC
            """,
            (session_id,),
        )
        return [(int(r[0]), str(r[1])) for r in cur.fetchall()]


def _fetch_media_chunks(
    conn, session_id: str
) -> dict[str, list[tuple[int, str, int]]]:
    """Return {video|screen: [(start_ms, minio_path, question_index), ...]}."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT media_type, minio_path, start_ms, question_index, created_at
            FROM interview_media
            WHERE session_id = %s
              AND media_type IN ('video', 'screen')
            -- Chronological stitch order: question advances over the session,
            -- start_ms resets per question. Sorting by start_ms first interleaves
            -- Q0/Q1/Q2 chunks and corrupts the MediaRecorder WebM concat.
            ORDER BY media_type, question_index ASC, start_ms ASC, created_at ASC
            """,
            (session_id,),
        )
        out: dict[str, list[tuple[int, str, int]]] = {"video": [], "screen": []}
        for media_type, path, start_ms, qi, _created in cur.fetchall():
            key = "video" if media_type == "video" else "screen"
            out[key].append((int(start_ms or 0), str(path), int(qi)))
        return out


def _question_starts_from_chunk_durations(
    chunks: list[tuple[int, int]],
) -> dict[int, int]:
    """Build global question start offsets from (question_index, duration_ms) rows.

    Rows must be in stitch order (question_index ASC, then chunk order).
    """
    starts: dict[int, int] = {}
    cursor_ms = 0
    for qi, dur in chunks:
        qi_i = int(qi)
        if qi_i not in starts:
            starts[qi_i] = cursor_ms
        cursor_ms += max(0, int(dur))
    return starts


def _fetch_media_start_by_question(conn, session_id: str) -> dict[int, int]:
    """Fallback timeline from DB placeholders when ffprobe is unavailable.

    Gateway finalize writes ``chunk_index * 10000`` placeholders (matching
    MediaRecorder timeslice). Prefer probed durations from local chunks when
    processing rich media — this helper is only a degraded path.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT question_index, start_ms, end_ms
            FROM interview_media
            WHERE session_id = %s
              AND media_type = 'video'
            ORDER BY question_index ASC, start_ms ASC, created_at ASC
            """,
            (session_id,),
        )
        rows = cur.fetchall()
    if not rows:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT question_index, start_ms, end_ms
                FROM interview_media
                WHERE session_id = %s
                  AND media_type = 'screen'
                ORDER BY question_index ASC, start_ms ASC, created_at ASC
                """,
                (session_id,),
            )
            rows = cur.fetchall()

    starts: dict[int, int] = {}
    cursor_ms = 0
    for i, (qi, start_ms, end_ms) in enumerate(rows):
        qi_i = int(qi)
        if qi_i not in starts:
            starts[qi_i] = cursor_ms
        dur = max(0, int(end_ms or 0) - int(start_ms or 0))
        if dur <= 0:
            cur_start = int(start_ms or 0)
            if i + 1 < len(rows):
                next_start = int(rows[i + 1][1] or 0)
                if next_start > cur_start:
                    dur = next_start - cur_start
            if dur <= 0:
                dur = 10_000
        cursor_ms += dur
    return starts


def _persist_probed_chunk_timeline(
    conn,
    session_id: str,
    media_type: str,
    probed: list[tuple[str, int, int]],
) -> None:
    """Rewrite interview_media start/end from probed durations (global clock).

    ``probed`` is [(minio_path, question_index, duration_ms), ...] in stitch order.
    """
    if not probed:
        return
    cursor_ms = 0
    with conn.cursor() as cur:
        for minio_path, _qi, dur in probed:
            dur_i = max(0, int(dur))
            if dur_i <= 0:
                dur_i = 10_000
            cur.execute(
                """
                UPDATE interview_media
                   SET start_ms = %s, end_ms = %s
                 WHERE session_id = %s
                   AND media_type = %s
                   AND minio_path = %s
                """,
                (cursor_ms, cursor_ms + dur_i, session_id, media_type, minio_path),
            )
            cursor_ms += dur_i
    conn.commit()


def _remap_chapters_to_questions(
    chapters: list[dict[str, Any]],
    question_starts: dict[int, int],
) -> list[dict[str, Any]]:
    """Assign each chapter to the question whose global window contains start_ms."""
    if not chapters:
        return []
    if not question_starts:
        return chapters

    boundaries = sorted(question_starts.items(), key=lambda kv: (kv[1], kv[0]))
    remapped: list[dict[str, Any]] = []
    for ch in chapters:
        t = int(ch.get("start_ms") or 0)
        assigned = boundaries[0][0]
        for qi, start in boundaries:
            if t >= start:
                assigned = qi
            else:
                break
        remapped.append({**ch, "question_index": int(assigned)})

    # Stable sentence_index per question after remapping.
    counters: dict[int, int] = {}
    for ch in remapped:
        qi = int(ch["question_index"])
        ch["sentence_index"] = counters.get(qi, 0)
        counters[qi] = ch["sentence_index"] + 1
    return remapped

def _media_chunk_count(media: dict[str, list[tuple[int, str, int]]]) -> int:
    return len(media.get("video") or []) + len(media.get("screen") or [])


def _wait_for_media_chunks(
    conn, session_id: str
) -> dict[str, list[tuple[int, str, int]]]:
    """Poll interview_media with exponential backoff after session.completed."""
    wait = LATCH_INITIAL_WAIT_SEC
    media = _fetch_media_chunks(conn, session_id)
    if _media_chunk_count(media) > 0:
        return media

    for attempt in range(LATCH_MAX_RETRIES):
        logger.info(
            "Waiting for media chunks session=%s attempt=%s/%s sleep=%.1fs",
            session_id,
            attempt + 1,
            LATCH_MAX_RETRIES,
            wait,
        )
        time.sleep(wait)
        media = _fetch_media_chunks(conn, session_id)
        if _media_chunk_count(media) > 0:
            return media
        wait = min(wait * 1.5, 30.0)

    return media


def _session_language(conn, session_id: str) -> str | None:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT language_preference FROM interview_sessions WHERE id = %s",
            (session_id,),
        )
        row = cur.fetchone()
        if not row:
            return None
        lang = (row[0] or "").strip().lower()
        return lang if lang in ("vi", "en") else None


def _replace_chapters(conn, session_id: str, chapters: list[dict[str, Any]]) -> None:
    with conn.cursor() as cur:
        cur.execute(
            "DELETE FROM interview_sentence_chapters WHERE session_id = %s",
            (session_id,),
        )
        for ch in chapters:
            cur.execute(
                """
                INSERT INTO interview_sentence_chapters
                  (session_id, question_index, sentence_index, start_ms, end_ms, sentence_text)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (session_id, question_index, sentence_index)
                DO UPDATE SET
                  start_ms = EXCLUDED.start_ms,
                  end_ms = EXCLUDED.end_ms,
                  sentence_text = EXCLUDED.sentence_text
                """,
                (
                    session_id,
                    ch["question_index"],
                    ch["sentence_index"],
                    ch["start_ms"],
                    ch["end_ms"],
                    ch["sentence_text"],
                ),
            )
    conn.commit()


def _upsert_pip(
    conn,
    session_id: str,
    *,
    minio_path: str | None,
    duration_ms: int,
    status: str,
    error_message: str | None = None,
) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO interview_pip_media
              (session_id, minio_path, duration_ms, status, error_message, updated_at)
            VALUES (%s, %s, %s, %s, %s, NOW())
            ON CONFLICT (session_id) DO UPDATE SET
              minio_path = EXCLUDED.minio_path,
              duration_ms = EXCLUDED.duration_ms,
              status = EXCLUDED.status,
              error_message = EXCLUDED.error_message,
              updated_at = NOW()
            """,
            (
                session_id,
                minio_path or "",
                duration_ms,
                status,
                error_message,
            ),
        )
    conn.commit()


def process_session(
    conn,
    minio_client: Minio,
    bucket: str,
    session_id: str,
    *,
    wait_for_media: bool = True,
) -> None:
    lang = _session_language(conn, session_id)
    qa_rows = _fetch_qa_audio(conn, session_id)
    media = (
        _wait_for_media_chunks(conn, session_id)
        if wait_for_media
        else _fetch_media_chunks(conn, session_id)
    )

    work = Path(tempfile.mkdtemp(prefix=f"richmedia_{session_id[:8]}_"))
    try:
        # --- Download camera/screen first so we can ffprobe real durations ---
        # Gateway finalize still writes chunk_index*10s placeholders; chapter
        # offsets must use probed length (last chunk is usually shorter).
        screen_local: list[Path] = []
        camera_local: list[Path] = []
        screen_meta: list[tuple[str, int, Path]] = []  # minio_path, qi, local
        camera_meta: list[tuple[str, int, Path]] = []

        for i, (_ms, path, qi) in enumerate(media.get("screen") or []):
            bkt, key = parse_s3_path(path, bucket)
            dest = work / f"screen_{i:04d}{Path(key).suffix or '.webm'}"
            try:
                download_minio_object(minio_client, bkt, key, dest)
                screen_local.append(dest)
                screen_meta.append((path, qi, dest))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Download screen chunk failed: %s", exc)
        for i, (_ms, path, qi) in enumerate(media.get("video") or []):
            bkt, key = parse_s3_path(path, bucket)
            dest = work / f"camera_{i:04d}{Path(key).suffix or '.webm'}"
            try:
                download_minio_object(minio_client, bkt, key, dest)
                camera_local.append(dest)
                camera_meta.append((path, qi, dest))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Download camera chunk failed: %s", exc)

        if not screen_local and not camera_local:
            if wait_for_media:
                _upsert_pip(
                    conn,
                    session_id,
                    minio_path=None,
                    duration_ms=0,
                    status="pending",
                    error_message="Waiting for camera/screen chunks (session.media_ready)",
                )
                raise MediaPendingError(
                    f"No camera/screen chunks in interview_media for session={session_id}"
                )
            _upsert_pip(
                conn,
                session_id,
                minio_path=None,
                duration_ms=0,
                status="failed",
                error_message="session.media_ready but no camera/screen chunks",
            )
            return

        # Prefer camera timeline; fall back to screen when cam missing.
        timeline_meta = camera_meta or screen_meta
        timeline_type = "video" if camera_meta else "screen"
        probed_rows: list[tuple[int, int]] = []
        probed_persist: list[tuple[str, int, int]] = []
        for minio_path, qi, dest in timeline_meta:
            dur = probe_duration_ms(dest)
            if dur <= 0:
                dur = 10_000
                logger.warning(
                    "ffprobe returned 0 for %s; falling back to 10s placeholder",
                    dest.name,
                )
            probed_rows.append((qi, dur))
            probed_persist.append((minio_path, qi, dur))

        media_start_by_q = _question_starts_from_chunk_durations(probed_rows)
        if not media_start_by_q:
            media_start_by_q = _fetch_media_start_by_question(conn, session_id)
        else:
            try:
                _persist_probed_chunk_timeline(
                    conn, session_id, timeline_type, probed_persist
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Failed to persist probed timeline session=%s: %s",
                    session_id,
                    exc,
                )
            logger.info(
                "Probed media timeline session=%s type=%s starts=%s",
                session_id,
                timeline_type,
                media_start_by_q,
            )

        # --- Word-level chapters (global PiP timeline offsets) ---
        all_chapters: list[dict[str, Any]] = []
        wav_duration_by_q: dict[int, int] = {}
        local_wavs: dict[int, Path] = {}

        for qi, s3_path in qa_rows:
            try:
                bkt, key = parse_s3_path(s3_path, bucket)
                dest = work / f"answer_q{qi}.wav"
                download_minio_object(minio_client, bkt, key, dest)
                try:
                    from audit.word_chapters import ensure_pcm_wav_16k

                    dest = ensure_pcm_wav_16k(dest, work / f"answer_q{qi}_pcm.wav")
                except Exception as conv_exc:  # noqa: BLE001
                    logger.warning(
                        "Answer audio normalize failed session=%s q=%s: %s",
                        session_id,
                        qi,
                        conv_exc,
                    )
                    continue
                local_wavs[qi] = dest
                try:
                    wav_duration_by_q[qi] = wav_duration_ms(dest)
                except Exception:  # noqa: BLE001
                    wav_duration_by_q[qi] = 0
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Download answer audio failed session=%s q=%s: %s",
                    session_id,
                    qi,
                    exc,
                )

        offsets = compute_question_timeline_offsets(
            list(local_wavs.keys()),
            media_start_by_q=media_start_by_q,
            wav_duration_by_q=wav_duration_by_q,
        )

        for qi, dest in local_wavs.items():
            try:
                chapters = build_chapters_for_qa(
                    dest,
                    question_index=qi,
                    timeline_offset_ms=offsets.get(qi, 0),
                    language=lang,
                )
                all_chapters.extend(chapters)
                # Backup write-back for report/eval when assemble-time STT skipped.
                try:
                    offline_text = " ".join(
                        str(ch.get("sentence_text") or "").strip()
                        for ch in chapters
                        if str(ch.get("sentence_text") or "").strip()
                    ).strip()
                    if not offline_text:
                        offline_text = transcribe_answer_text_offline(
                            dest, language=lang
                        )
                    if offline_text:
                        write_back_answer_text(
                            conn,
                            session_id=session_id,
                            question_index=qi,
                            offline_text=offline_text,
                        )
                    else:
                        mark_offline_attempted(
                            conn,
                            session_id=session_id,
                            question_index=qi,
                            source="offline_failed",
                        )
                except Exception as wb_exc:  # noqa: BLE001
                    logger.warning(
                        "Offline write-back failed session=%s q=%s: %s",
                        session_id,
                        qi,
                        wb_exc,
                    )
                    try:
                        mark_offline_attempted(
                            conn,
                            session_id=session_id,
                            question_index=qi,
                            source="offline_failed",
                        )
                    except Exception:  # noqa: BLE001
                        pass
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Chapter STT failed session=%s q=%s: %s", session_id, qi, exc
                )
                try:
                    mark_offline_attempted(
                        conn,
                        session_id=session_id,
                        question_index=qi,
                        source="offline_failed",
                    )
                except Exception:  # noqa: BLE001
                    pass
        try:
            maybe_emit_offline_ready(conn, session_id)
        except Exception as ready_exc:  # noqa: BLE001
            logger.warning(
                "offline ready emit failed session=%s: %s", session_id, ready_exc
            )
        if all_chapters:
            _replace_chapters(conn, session_id, all_chapters)
            logger.info(
                "Wrote %d sentence chapters for session=%s offsets=%s",
                len(all_chapters),
                session_id,
                offsets,
            )

        # --- PiP stitch ---
        out_mp4 = work / "pip.mp4"
        tts_local: list[TtsClip] = []
        for i, (start_ms, path) in enumerate(_fetch_tts_clips(conn, session_id)):
            try:
                bkt, key = parse_s3_path(path, bucket)
                dest = work / f"tts_{i:04d}{Path(key).suffix or '.wav'}"
                download_minio_object(minio_client, bkt, key, dest)
                tts_local.append(TtsClip(path=dest, start_ms=start_ms))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Download TTS clip failed: %s", exc)

        ok = stitch_pip_from_chunks(
            screen_chunks=screen_local,
            camera_chunks=camera_local,
            output_path=out_mp4,
            work_dir=work,
            tts_clips=tts_local,
        )
        if not ok:
            _upsert_pip(
                conn,
                session_id,
                minio_path=None,
                duration_ms=0,
                status="failed",
                error_message="ffmpeg PiP stitch failed",
            )
            return

        object_key = f"sessions/{session_id}/pip/interview-pip.mp4"
        minio_client.fput_object(
            bucket,
            object_key,
            str(out_mp4),
            content_type="video/mp4",
        )
        duration_ms = probe_duration_ms(out_mp4)
        minio_path = f"s3://{bucket}/{object_key}"
        _upsert_pip(
            conn,
            session_id,
            minio_path=minio_path,
            duration_ms=duration_ms,
            status="ready",
        )
        logger.info("PiP ready session=%s path=%s", session_id, minio_path)

        # Netflix seek needs chapters even when answer WAVs were missing /
        # mis-attached (e.g. greeting stole Q1 path). Fall back to PiP audio.
        if not all_chapters and out_mp4.is_file():
            try:
                from audit.word_chapters import (
                    build_chapters_for_qa,
                    ensure_pcm_wav_16k,
                )

                pip_wav = ensure_pcm_wav_16k(out_mp4, work / "pip_audio.wav")
                fallback_qi = min(media_start_by_q.keys()) if media_start_by_q else 0
                raw_chapters = build_chapters_for_qa(
                    pip_wav,
                    question_index=fallback_qi,
                    timeline_offset_ms=0,
                    language=lang,
                )
                all_chapters = _remap_chapters_to_questions(
                    raw_chapters, media_start_by_q
                )
                if all_chapters:
                    _replace_chapters(conn, session_id, all_chapters)
                    logger.info(
                        "Wrote %d PiP-audio fallback chapters session=%s qi_map=%s",
                        len(all_chapters),
                        session_id,
                        media_start_by_q,
                    )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "PiP audio chapter fallback failed session=%s: %s",
                    session_id,
                    exc,
                )
    finally:
        shutil.rmtree(work, ignore_errors=True)


class RichMediaWorker:
    def __init__(self) -> None:
        self._stop = threading.Event()
        self._consumer: KafkaConsumerClient | None = None
        self._brokers = os.environ.get("KAFKA_BROKERS", "kafka:9092")
        self._bucket = os.environ.get("MINIO_BUCKET", "interview-platform")
        self._minio = Minio(
            os.environ.get("MINIO_ENDPOINT", "minio:9000"),
            access_key=os.environ.get("MINIO_ACCESS_KEY", "minioadmin"),
            secret_key=os.environ.get("MINIO_SECRET_KEY", "minioadmin"),
            secure=os.environ.get("MINIO_SECURE", "false").lower() == "true",
        )

    def stop(self) -> None:
        self._stop.set()

    def run_forever(self) -> None:
        logging.basicConfig(
            level=logging.INFO,
            format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
        )
        # Soft CPU throttle vs live ai-service
        os.environ.setdefault("OMP_NUM_THREADS", "1")
        os.environ.setdefault("WHISPER_N_THREADS", "1")
        logger.info(
            "Rich media worker starting (topics=%s group=%s)", TOPICS, GROUP_ID
        )
        while not self._stop.is_set():
            try:
                self._consume_loop()
            except Exception as exc:  # noqa: BLE001
                logger.error("Rich media worker loop error: %s", exc)
                time.sleep(5)

    def _consume_loop(self) -> None:
        self._consumer = KafkaConsumerClient(
            *TOPICS,
            bootstrap_servers=self._brokers.split(","),
            group_id=GROUP_ID,
            enable_auto_commit=False,
            auto_offset_reset="earliest",
            value_deserializer=lambda v: json.loads(v.decode("utf-8")),
            max_poll_records=1,
            consumer_timeout_ms=1000,
        )
        try:
            while not self._stop.is_set():
                polled = self._consumer.poll(timeout_ms=1000, max_records=1)
                if not polled:
                    continue
                for _tp, messages in polled.items():
                    for message in messages:
                        self._handle_message(message)
        finally:
            try:
                self._consumer.close()
            except Exception:  # noqa: BLE001
                pass

    def _handle_message(self, message: Any) -> None:
        payload = message.value or {}
        inner = payload.get("payload") if isinstance(payload, dict) else None
        data = inner if isinstance(inner, dict) else payload
        if not isinstance(data, dict):
            data = {}
        session_id = (
            data.get("sessionId")
            or data.get("session_id")
            or payload.get("sessionId")
            or payload.get("session_id")
        )
        topic = getattr(message, "topic", "") or ""
        if not session_id:
            logger.warning("%s without sessionId: %s", topic or "event", payload)
            _commit_message(self._consumer, message)  # type: ignore[arg-type]
            return

        # media_ready means chunks should already exist — skip long latch.
        wait_for_media = topic != "session.media_ready"

        conn = None
        try:
            conn = _db_connect()
            _ensure_schema(conn)
            process_session(
                conn,
                self._minio,
                self._bucket,
                str(session_id),
                wait_for_media=wait_for_media,
            )
            _commit_message(self._consumer, message)  # type: ignore[arg-type]
            logger.info("Rich media done session=%s topic=%s", session_id, topic)
        except MediaPendingError as exc:
            # Chapters may already be written; PiP waits for session.media_ready.
            # Commit so we do not hot-loop on session.completed.
            logger.warning(
                "Rich media pending session=%s (committed; await media_ready): %s",
                session_id,
                exc,
            )
            _commit_message(self._consumer, message)  # type: ignore[arg-type]
        except Exception as exc:  # noqa: BLE001
            logger.error(
                "Rich media failed session=%s: %s", session_id, exc, exc_info=True
            )
            # Do not commit — allow redelivery for unexpected failures
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:  # noqa: BLE001
                    pass


def main() -> None:
    worker = RichMediaWorker()

    def _handle(signum: int, _frame: object) -> None:
        logger.info("Received signal %s — stopping rich media worker", signum)
        worker.stop()

    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)
    worker.run_forever()


if __name__ == "__main__":
    main()
