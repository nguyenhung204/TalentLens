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
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from kafka import KafkaConsumer as KafkaConsumerClient
from kafka.serializer import Deserializer
from minio import Minio

from .stitching import TtsClip, probe_duration_ms, stitch_pip_from_chunks
from audit.object_storage import download_minio_object, parse_s3_path
from .chapters import (
    build_chapters_for_qa,
    compute_question_timeline_offsets,
    ensure_pcm_wav_16k,
    transcribe_answer_text_offline,
    wav_duration_ms,
)
from .offline_transcription import (
    mark_offline_attempted,
    maybe_emit_offline_ready,
    write_back_answer_text,
)
from .jobs import (
    RichMediaJob,
    claim_due_job,
    enqueue_job,
    enqueue_unhealthy_sessions,
    mark_ready as mark_job_ready,
    schedule_retry,
)
from .timeline import (
    question_starts_from_chunk_durations,
    remap_chapters_to_questions,
)
from audit.worker_health import WorkerHealthServer

from .repository import (
    _ensure_schema,
    _db_connect,
    _fetch_tts_clips,
    _fetch_qa_audio,
    _fetch_media_chunks,
    _fetch_media_start_by_question,
    _persist_probed_chunk_timeline,
    _session_language,
    _replace_chapters,
    _upsert_pip,
)

# Compatibility names for existing operational scripts and tests.
_question_starts_from_chunk_durations = question_starts_from_chunk_durations
_remap_chapters_to_questions = remap_chapters_to_questions

logger = logging.getLogger("rich_media_worker")


class JsonValueDeserializer(Deserializer):
    """Kafka-python 3.x-compatible JSON value deserializer."""

    def deserialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: bytes | None,
    ) -> object:
        del topic, headers
        return json.loads(data.decode("utf-8")) if data else None

TOPICS = ["session.completed", "session.media_ready"]
# Dedicated group — does not compete with integrity or live ai-service consumers.
GROUP_ID = "ai-service-rich-media-lowprio"

LATCH_MAX_RETRIES = int(os.environ.get("RICH_MEDIA_LATCH_MAX_RETRIES", "8"))
LATCH_INITIAL_WAIT_SEC = float(os.environ.get("RICH_MEDIA_LATCH_SEC", "8"))
# A completed MP4 which is much shorter than its source chunks is corrupt even
# when FFmpeg exits successfully (a common failure mode with MediaRecorder
# WebM timeslices). Never expose it as a playable recording.
MIN_PIP_DURATION_RATIO = float(os.environ.get("RICH_MEDIA_MIN_PIP_DURATION_RATIO", "0.80"))
RECONCILE_INTERVAL_SECONDS = float(os.environ.get("RICH_MEDIA_RECONCILE_INTERVAL_SECONDS", "30"))
RECONCILE_BATCH_SIZE = int(os.environ.get("RICH_MEDIA_RECONCILE_BATCH_SIZE", "20"))
JOBS_PER_PASS = int(os.environ.get("RICH_MEDIA_JOBS_PER_PASS", "1"))
JOB_LOOP_TICK_SECONDS = 1.0
JOB_THREAD_JOIN_SECONDS = float(os.environ.get("RICH_MEDIA_JOB_JOIN_SECONDS", "20"))


@dataclass(frozen=True)
class RichMediaResult:
    """Durable outcome used by the retry queue after one rendering attempt."""

    pip_status: str
    duration_ms: int
    chapter_count: int
    error_message: str | None = None

    @property
    def complete(self) -> bool:
        return self.pip_status == "ready" and self.chapter_count > 0


class MediaPendingError(Exception):
    """Retryable: camera/screen chunks not finalized yet — do not Kafka-commit."""


def _pip_duration_is_acceptable(
    rendered_duration_ms: int,
    expected_duration_ms: int,
    *,
    minimum_ratio: float = MIN_PIP_DURATION_RATIO,
) -> bool:
    """Return whether an FFmpeg output covers a safe proportion of its source.

    The final MediaRecorder timeslice and camera/screen tracks can differ a
    little, so this is deliberately tolerant. A 30-second MP4 from several
    minutes of uploaded chunks, however, is always a failed stitch.
    """
    expected = max(0, int(expected_duration_ms))
    rendered = max(0, int(rendered_duration_ms))
    if expected <= 0:
        return rendered > 0
    ratio = min(1.0, max(0.0, float(minimum_ratio)))
    return rendered >= max(1_000, int(expected * ratio))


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


def _media_chunk_count(media: dict[str, list[tuple[int, str, int]]]) -> int:
    return len(media.get("video") or []) + len(media.get("screen") or [])


def _wait_for_media_chunks(conn, session_id: str) -> dict[str, list[tuple[int, str, int]]]:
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


def process_session(
    conn,
    minio_client: Minio,
    bucket: str,
    session_id: str,
    *,
    wait_for_media: bool = True,
) -> RichMediaResult:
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
            return RichMediaResult(
                pip_status="failed",
                duration_ms=0,
                chapter_count=0,
                error_message="No verified camera/screen media",
            )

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

        media_start_by_q = question_starts_from_chunk_durations(probed_rows)
        expected_pip_duration_ms = sum(duration for _qi, duration in probed_rows)
        if not media_start_by_q:
            media_start_by_q = _fetch_media_start_by_question(conn, session_id)
        else:
            try:
                _persist_probed_chunk_timeline(conn, session_id, timeline_type, probed_persist)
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
                    offline_text = transcribe_answer_text_offline(
                        dest, language=lang, retain_rejected=True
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
                logger.warning("Chapter STT failed session=%s q=%s: %s", session_id, qi, exc)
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
            logger.warning("offline ready emit failed session=%s: %s", session_id, ready_exc)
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
            return RichMediaResult(
                pip_status="failed",
                duration_ms=0,
                chapter_count=len(all_chapters),
                error_message="ffmpeg PiP stitch failed",
            )

        duration_ms = probe_duration_ms(out_mp4)
        if not _pip_duration_is_acceptable(duration_ms, expected_pip_duration_ms):
            message = (
                "PiP output is too short: "
                f"rendered={duration_ms}ms expected~{expected_pip_duration_ms}ms "
                f"minimum_ratio={MIN_PIP_DURATION_RATIO:.2f}"
            )
            logger.error("%s session=%s", message, session_id)
            _upsert_pip(
                conn,
                session_id,
                minio_path=None,
                duration_ms=duration_ms,
                status="failed",
                error_message=message,
            )
            return RichMediaResult(
                pip_status="failed",
                duration_ms=duration_ms,
                chapter_count=len(all_chapters),
                error_message=message,
            )
        object_key = f"sessions/{session_id}/pip/interview-pip.mp4"
        minio_client.fput_object(
            bucket,
            object_key,
            str(out_mp4),
            content_type="video/mp4",
        )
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
                pip_wav = ensure_pcm_wav_16k(out_mp4, work / "pip_audio.wav")
                fallback_qi = min(media_start_by_q.keys()) if media_start_by_q else 0
                raw_chapters = build_chapters_for_qa(
                    pip_wav,
                    question_index=fallback_qi,
                    timeline_offset_ms=0,
                    language=lang,
                )
                all_chapters = remap_chapters_to_questions(raw_chapters, media_start_by_q)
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
        if not all_chapters:
            return RichMediaResult(
                pip_status="ready",
                duration_ms=duration_ms,
                chapter_count=0,
                error_message="PiP rendered but no usable transcript chapters were produced",
            )
        return RichMediaResult(
            pip_status="ready",
            duration_ms=duration_ms,
            chapter_count=len(all_chapters),
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)


class RichMediaWorker:
    """Kafka intake + a separate job runner thread.

    The consumer thread only polls and durably enqueues (``rich_media_jobs``),
    committing each record right after. Heavy ``process_session`` work (PiP
    stitch + offline STT, often many minutes) runs on the job thread against
    lease-based DB claims, so polling never stalls behind a job and the group
    member is never evicted for exceeding ``max_poll_interval_ms``.
    """

    def __init__(self) -> None:
        self._stop = threading.Event()
        self._consumer: KafkaConsumerClient | None = None
        self._last_reconcile_at = 0.0
        self._job_thread: threading.Thread | None = None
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
        logger.info("Rich media worker starting (topics=%s group=%s)", TOPICS, GROUP_ID)
        health = WorkerHealthServer(int(os.environ.get("WORKER_HEALTH_PORT", "8092")))
        health.start()
        self._start_job_thread()
        try:
            self._run_forever()
        finally:
            self._stop.set()
            if self._job_thread is not None:
                # A running job keeps its DB lease; if we exit first the lease
                # simply expires and another replica / restart reclaims it.
                self._job_thread.join(timeout=JOB_THREAD_JOIN_SECONDS)
            health.stop()

    def _start_job_thread(self) -> None:
        if self._job_thread is not None and self._job_thread.is_alive():
            return
        self._job_thread = threading.Thread(
            target=self._job_loop,
            name="rich-media-jobs",
            daemon=True,
        )
        self._job_thread.start()

    def _job_loop(self) -> None:
        """Reconcile + drain due jobs, independent of the Kafka poll loop."""
        while not self._stop.is_set():
            try:
                self._reconcile_if_due()
            except Exception as exc:  # noqa: BLE001
                logger.error("Rich media job loop error: %s", exc, exc_info=True)
            self._stop.wait(JOB_LOOP_TICK_SECONDS)

    def _run_forever(self) -> None:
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
            value_deserializer=JsonValueDeserializer(),
            max_poll_records=1,
            # Rich-media/STT jobs can exceed Kafka's five-minute default.
            max_poll_interval_ms=1_200_000,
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

    def _reconcile_if_due(self) -> None:
        now = time.monotonic()
        if now - self._last_reconcile_at < RECONCILE_INTERVAL_SECONDS:
            return
        self._last_reconcile_at = now

        conn = None
        try:
            conn = _db_connect()
            _ensure_schema(conn)
            discovered = enqueue_unhealthy_sessions(conn, limit=RECONCILE_BATCH_SIZE)
            if discovered:
                logger.info("Rich media reconciliation queued=%s", discovered)
            self._drain_due_jobs(conn)
        except Exception as exc:  # noqa: BLE001
            logger.error("Rich media reconciliation failed: %s", exc, exc_info=True)
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:  # noqa: BLE001
                    pass

    def _drain_due_jobs(self, conn) -> None:
        for _ in range(max(1, JOBS_PER_PASS)):
            job = claim_due_job(conn)
            if job is None:
                return
            self._run_job(conn, job)

    def _run_job(self, conn, job: RichMediaJob) -> None:
        try:
            result = process_session(
                conn,
                self._minio,
                self._bucket,
                job.session_id,
                wait_for_media=False,
            )
            if result.complete:
                if mark_job_ready(conn, job):
                    logger.info(
                        "Rich media ready session=%s duration_ms=%s chapters=%s",
                        job.session_id,
                        result.duration_ms,
                        result.chapter_count,
                    )
                return
            error = result.error_message or (
                "Rich-media output did not include both a playable PiP and transcript"
            )
        except Exception as exc:  # noqa: BLE001
            error = f"{type(exc).__name__}: {exc}"
            logger.exception("Rich media job failed session=%s", job.session_id)

        if schedule_retry(conn, job, error):
            logger.warning(
                "Rich media retry scheduled session=%s attempt=%s: %s",
                job.session_id,
                job.attempt_count + 1,
                error,
            )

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
        conn = None
        try:
            conn = _db_connect()
            _ensure_schema(conn)
            raw_revision = data.get("revision") or payload.get("revision") or 0
            try:
                revision = max(0, int(raw_revision))
            except (TypeError, ValueError):
                revision = 0
            enqueue_job(conn, str(session_id), revision)
            _commit_message(self._consumer, message)  # type: ignore[arg-type]
            logger.info("Rich media queued session=%s topic=%s", session_id, topic)
        except Exception as exc:  # noqa: BLE001
            logger.error("Rich media failed session=%s: %s", session_id, exc, exc_info=True)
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
