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

from audit.pip_stitch import probe_duration_ms, stitch_pip_from_chunks
from audit.voice_integrity import download_minio_object, parse_s3_path
from audit.word_chapters import (
    build_chapters_for_qa,
    compute_question_timeline_offsets,
    wav_duration_ms,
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


def _fetch_media_chunks(conn, session_id: str) -> dict[str, list[tuple[int, str]]]:
    """Return {video|screen: [(start_ms, minio_path), ...]} sorted by start_ms."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT media_type, minio_path, start_ms, question_index
            FROM interview_media
            WHERE session_id = %s
              AND media_type IN ('video', 'screen')
            ORDER BY media_type, start_ms ASC, question_index ASC
            """,
            (session_id,),
        )
        out: dict[str, list[tuple[int, str]]] = {"video": [], "screen": []}
        for media_type, path, start_ms, _qi in cur.fetchall():
            key = "video" if media_type == "video" else "screen"
            out[key].append((int(start_ms or 0), str(path)))
        return out


def _fetch_media_start_by_question(conn, session_id: str) -> dict[int, int]:
    """Earliest interview_media.start_ms per question (video/screen)."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT question_index, MIN(start_ms) AS start_ms
            FROM interview_media
            WHERE session_id = %s
              AND media_type IN ('video', 'screen')
            GROUP BY question_index
            """,
            (session_id,),
        )
        return {int(r[0]): int(r[1] or 0) for r in cur.fetchall()}


def _media_chunk_count(media: dict[str, list[tuple[int, str]]]) -> int:
    return len(media.get("video") or []) + len(media.get("screen") or [])


def _wait_for_media_chunks(
    conn, session_id: str
) -> dict[str, list[tuple[int, str]]]:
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
    media_start_by_q = _fetch_media_start_by_question(conn, session_id)

    work = Path(tempfile.mkdtemp(prefix=f"richmedia_{session_id[:8]}_"))
    try:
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
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Chapter STT failed session=%s q=%s: %s", session_id, qi, exc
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
        screen_local: list[Path] = []
        camera_local: list[Path] = []
        for i, (_ms, path) in enumerate(media.get("screen") or []):
            bkt, key = parse_s3_path(path, bucket)
            dest = work / f"screen_{i:04d}{Path(key).suffix or '.webm'}"
            try:
                download_minio_object(minio_client, bkt, key, dest)
                screen_local.append(dest)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Download screen chunk failed: %s", exc)
        for i, (_ms, path) in enumerate(media.get("video") or []):
            bkt, key = parse_s3_path(path, bucket)
            dest = work / f"camera_{i:04d}{Path(key).suffix or '.webm'}"
            try:
                download_minio_object(minio_client, bkt, key, dest)
                camera_local.append(dest)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Download camera chunk failed: %s", exc)

        if not screen_local and not camera_local:
            if wait_for_media:
                # session.completed raced ahead of finalize — await media_ready.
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

        out_mp4 = work / "pip.mp4"
        ok = stitch_pip_from_chunks(
            screen_chunks=screen_local,
            camera_chunks=camera_local,
            output_path=out_mp4,
            work_dir=work,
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
                all_chapters = build_chapters_for_qa(
                    pip_wav,
                    question_index=0,
                    timeline_offset_ms=0,
                    language=lang,
                )
                if all_chapters:
                    _replace_chapters(conn, session_id, all_chapters)
                    logger.info(
                        "Wrote %d PiP-audio fallback chapters session=%s",
                        len(all_chapters),
                        session_id,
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
