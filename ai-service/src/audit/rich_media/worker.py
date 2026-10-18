"""Post-interview rich media worker (Kafka session.completed / media_ready).

Builds:
  - interview_sentence_chapters via offline word-level Whisper
  - interview_pip_media via FFmpeg PiP stitch (camera audio)

Never runs on the live STT/TTS path — separate consumer group + process.
"""

import logging
import os
import signal
import threading
import time
from typing import Any

from audit.object_storage import minio_client_from_env
from audit.worker_health import WorkerHealthServer
from audit.worker_heartbeat import WorkerHeartbeat
from messaging.errors import PermanentMessageError
from messaging.worker_consumer import SettledWorkerConsumer, unwrap_session_event

from .jobs import (
    RichMediaJob,
    claim_due_job,
    enqueue_job,
    enqueue_unhealthy_sessions,
    mark_ready as mark_job_ready,
    schedule_retry,
)
from .repository import _db_connect, _ensure_schema
from .session_processing import (  # noqa: F401 - re-exported for scripts/tests
    LATCH_INITIAL_WAIT_SEC,
    LATCH_MAX_RETRIES,
    MIN_PIP_DURATION_RATIO,
    MediaPendingError,
    RichMediaResult,
    _pip_duration_is_acceptable,
    _wait_for_media_chunks,
    process_session,
)
from .timeline import (
    question_starts_from_chunk_durations,
    remap_chapters_to_questions,
)

# Compatibility names for existing operational scripts and tests.
_question_starts_from_chunk_durations = question_starts_from_chunk_durations
_remap_chapters_to_questions = remap_chapters_to_questions

logger = logging.getLogger("rich_media_worker")

TOPICS = ["session.completed", "session.media_ready"]
# Dedicated group — does not compete with integrity or live ai-service consumers.
GROUP_ID = "ai-service-rich-media-lowprio"
# Row name in worker_heartbeats (read by the gateway admin ops status).
HEARTBEAT_WORKER_NAME = "rich-media-worker"
RECONCILE_INTERVAL_SECONDS = float(os.environ.get("RICH_MEDIA_RECONCILE_INTERVAL_SECONDS", "30"))
RECONCILE_BATCH_SIZE = int(os.environ.get("RICH_MEDIA_RECONCILE_BATCH_SIZE", "20"))
# Upper bound of jobs run per drain pass before the loop re-checks stop /
# reconciliation. The loop drains again immediately while work remains, so
# this bounds latency of those checks, not throughput.
JOBS_PER_PASS = max(1, int(os.environ.get("RICH_MEDIA_JOBS_PER_PASS", "5")))
# Idle wait once no job is due (also the retry-after-error wait).
JOB_LOOP_TICK_SECONDS = float(os.environ.get("RICH_MEDIA_JOB_IDLE_SECONDS", "1.0"))
JOB_THREAD_JOIN_SECONDS = float(os.environ.get("RICH_MEDIA_JOB_JOIN_SECONDS", "20"))
# Intake only enqueues a DB job per record, but keep the historical head-room.
MAX_POLL_INTERVAL_MS = 1_200_000
RECONNECT_DELAY_SECONDS = 5


def _close_quietly(conn) -> None:
    if conn is None:
        return
    try:
        conn.close()
    except Exception:  # noqa: BLE001
        pass


class RichMediaWorker:
    """Kafka intake + a separate job runner thread.

    The consumer thread only polls and durably enqueues (``rich_media_jobs``),
    committing each record right after; a failed enqueue rewinds the partition
    and retries, then dead-letters (shared ``messaging.worker_consumer``). Heavy ``process_session`` work (PiP
    stitch + offline STT, often many minutes) runs on the job thread against
    lease-based DB claims, so polling never stalls behind a job and the group
    member is never evicted for exceeding ``max_poll_interval_ms``.
    """

    def __init__(self) -> None:
        self._stop = threading.Event()
        self._last_reconcile_at = 0.0
        self._job_thread: threading.Thread | None = None
        self._brokers = os.environ.get("KAFKA_BROKERS", "kafka:9092")
        self._bucket = os.environ.get("MINIO_BUCKET", "interview-platform")
        self._minio = minio_client_from_env()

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
        heartbeat = WorkerHeartbeat(HEARTBEAT_WORKER_NAME, _db_connect)
        heartbeat.start()
        self._start_job_thread()
        try:
            self._run_forever()
        finally:
            self._stop.set()
            heartbeat.stop()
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
        """Reconcile periodically; drain due jobs continuously.

        Draining used to happen only inside the 30s reconcile pass (one job
        each), capping throughput at ~2 jobs/min regardless of backlog.
        """
        while not self._stop.is_set():
            ran = 0
            try:
                self._reconcile_if_due()
                ran = self._drain_pass()
            except Exception as exc:  # noqa: BLE001
                logger.error("Rich media job loop error: %s", exc, exc_info=True)
            if ran < JOBS_PER_PASS:
                # Queue empty (or error): idle briefly. A full pass means more
                # work is likely due, so loop again right away.
                self._stop.wait(JOB_LOOP_TICK_SECONDS)

    def _run_forever(self) -> None:
        while not self._stop.is_set():
            try:
                self._consume_loop()
            except Exception as exc:  # noqa: BLE001
                logger.error("Rich media worker loop error: %s", exc)
                self._stop.wait(RECONNECT_DELAY_SECONDS)

    def _consume_loop(self) -> None:
        SettledWorkerConsumer(
            name="rich-media",
            topics=TOPICS,
            group_id=GROUP_ID,
            brokers=self._brokers,
            handle=self._handle_message,
            stop_event=self._stop,
            max_poll_interval_ms=MAX_POLL_INTERVAL_MS,
        ).run()

    def _reconcile_if_due(self) -> None:
        """Discover sessions with incomplete outputs (Kafka-independent backfill)."""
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
        except Exception as exc:  # noqa: BLE001
            logger.error("Rich media reconciliation failed: %s", exc, exc_info=True)
        finally:
            _close_quietly(conn)

    def _drain_pass(self) -> int:
        """Run up to ``JOBS_PER_PASS`` due jobs on one connection; returns count."""
        conn = _db_connect()
        try:
            _ensure_schema(conn)
            return self._drain_due_jobs(conn)
        finally:
            _close_quietly(conn)

    def _drain_due_jobs(self, conn) -> int:
        ran = 0
        while ran < JOBS_PER_PASS and not self._stop.is_set():
            job = claim_due_job(conn)
            if job is None:
                break
            self._run_job(conn, job)
            ran += 1
        return ran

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
        """Durably enqueue a render job; raising makes the loop retry / dead-letter."""
        session_id, data = unwrap_session_event(message.value)
        topic = getattr(message, "topic", "") or "event"
        if not session_id:
            raise PermanentMessageError(f"{topic} without sessionId")

        payload = message.value if isinstance(message.value, dict) else {}
        raw_revision = data.get("revision") or payload.get("revision") or 0
        try:
            revision = max(0, int(raw_revision))
        except (TypeError, ValueError):
            revision = 0

        conn = _db_connect()
        try:
            _ensure_schema(conn)
            enqueue_job(conn, session_id, revision)
        finally:
            _close_quietly(conn)
        logger.info("Rich media queued session=%s topic=%s", session_id, topic)


def main() -> None:
    # Admin settings carry ``stt.model``: the offline passes use the model the
    # operator chose for live STT.
    from infrastructure.settings import cfg

    cfg.refresh_once(timeout=5.0)
    cfg.start_background_refresh()
    worker = RichMediaWorker()

    def _handle(signum: int, _frame: object) -> None:
        logger.info("Received signal %s — stopping rich media worker", signum)
        worker.stop()

    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)
    worker.run_forever()


if __name__ == "__main__":
    main()
