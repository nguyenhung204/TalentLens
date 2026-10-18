"""Post-interview integrity audit worker (Kafka session.completed).

Aggregates vision signals + cadence feedback + async voiceprint into
``integrity_reports``. Designed as a separate process so it never contends
with live VieNeu/Whisper CPU on the interview critical path.

Critical/High hardening:
- MAX aggregation for cumulative frontend telemetry counters
- Exponential backoff latch waiting for final-turn audio/cadence
- Manual Kafka offset commit only after successful UPSERT; a failed audit
  rewinds the partition and retries with backoff, then dead-letters to
  ``session.completed.dlq`` (shared ``messaging.worker_consumer`` loop)
- Greeting / q-0 preferred as voice baseline
"""

from __future__ import annotations

import json
import logging
import os
import signal
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Any

from minio import Minio

from infrastructure.connection_config import db_connect
from messaging.errors import PermanentMessageError
from messaging.worker_consumer import SettledWorkerConsumer, unwrap_session_event

from .artifacts import (
    _aggregate_cadence,
    _count_ready_audio,
    _fetch_session_artifacts,
    wait_for_session_artifacts,
)
from .proctoring_context import fetch_proctoring_context
from .scoring import build_integrity_report
from .audio_io import TARGET_SR
from .second_voice import AnswerAudio, detect_second_voice, persist_second_voice_events
from .vision import _aggregate_vision
from .voice import VoiceprintAuditor
from ..object_storage import download_minio_object, minio_client_from_env, parse_s3_path
from ..worker_health import WorkerHealthServer
from ..worker_heartbeat import WorkerHeartbeat

logger = logging.getLogger("integrity.worker")


TOPIC = "session.completed"
# A forfeited session never emits session.completed, but the browser still
# finalizes its recording (gateway publishes session.media_ready). Audit
# forfeited sessions from that event so HR gets real evidence, not just a
# synthetic RED.
FORFEIT_TRIGGER_TOPIC = "session.media_ready"
GROUP_ID = "ai-service-integrity-audit"
# One audit = artifact latch (~30s worst case) + voiceprint over a handful of
# WAVs; leave ample head-room so the broker never evicts us mid-audit.
MAX_POLL_INTERVAL_MS = 10 * 60 * 1000
RECONNECT_DELAY_SECONDS = 5

MIN_BASELINE_BYTES = 30_720  # ~1s of 16kHz mono PCM16 WAV with header


# Row name in worker_heartbeats (read by the gateway admin ops status).
HEARTBEAT_WORKER_NAME = "integrity-worker"


def _db_connect():
    """Plain connection from the shared ai-service DB config (no secret default)."""
    return db_connect()


def _ensure_integrity_schema(conn) -> None:
    """Idempotent schema for volumes initialized before 09-integrity-reports.sql."""
    with conn.cursor() as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS integrity_reports (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
                final_trust_score DECIMAL(4,3) NOT NULL DEFAULT 1.0,
                integrity_tag VARCHAR(16) NOT NULL DEFAULT 'GREEN'
                    CHECK (integrity_tag IN ('GREEN', 'YELLOW', 'RED')),
                vision_telemetry JSONB NOT NULL DEFAULT '{}'::jsonb,
                voice_biometrics JSONB NOT NULL DEFAULT '{}'::jsonb,
                behavioral_cadence JSONB NOT NULL DEFAULT '{}'::jsonb,
                action_taken VARCHAR(64) NOT NULL DEFAULT 'NONE',
                scorecard JSONB NOT NULL DEFAULT '{}'::jsonb,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (session_id)
            )
            """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS idx_integrity_reports_tag
                ON integrity_reports (integrity_tag)
            """)
    conn.commit()


def _is_greeting_baseline_path(path: Path, minio_path: str, q_idx: int) -> bool:
    name = path.name.lower()
    lower = (minio_path or "").lower()
    return (
        name.startswith("greeting.")
        or name.startswith("q-0.")
        or name == "0.wav"
        or "greeting" in lower
        or "/q-0." in lower
        or lower.endswith("/0.wav")
        or q_idx == 0
    )


def _pick_baseline_index(audio_paths: list[tuple[int, str]]) -> int:
    """Prefer greeting / q-0 / lowest question_index as voice baseline."""
    for i, (q_idx, path) in enumerate(audio_paths):
        lower = path.lower()
        name = Path(path).name.lower()
        if (
            "greeting" in lower
            or name.startswith("q-0.")
            or "/0.wav" in lower
            or lower.endswith("/0.wav")
            or q_idx == 0
        ):
            return i
    return 0


def _select_baseline_and_turns(
    downloaded: list[tuple[int, str, Path]],
) -> tuple[Path | None, list[Path]]:
    """Pick greeting/q-0 baseline; skip tiny files (< MIN_BASELINE_BYTES)."""
    if not downloaded:
        return None, []

    valid = [(q, p, path) for q, p, path in downloaded if path.stat().st_size >= MIN_BASELINE_BYTES]
    pool = valid or list(downloaded)

    baseline: Path | None = None
    for q_idx, minio_path, path in pool:
        if _is_greeting_baseline_path(path, minio_path, q_idx):
            baseline = path
            break

    if baseline is None:
        # Fallback: earliest sufficiently large WAV by mtime.
        ordered = sorted(pool, key=lambda t: t[2].stat().st_mtime)
        large = [t for t in ordered if t[2].stat().st_size >= MIN_BASELINE_BYTES]
        pick = large[0] if large else (ordered[0] if ordered else None)
        baseline = pick[2] if pick else None

    if baseline is None:
        return None, []
    turns = [path for _q, _p, path in pool if path != baseline]
    return baseline, turns


def _upsert_report(conn, session_id: str, report: dict[str, Any]) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO integrity_reports (
                id, session_id, final_trust_score, integrity_tag,
                vision_telemetry, voice_biometrics, behavioral_cadence,
                action_taken, scorecard
            ) VALUES (%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb,%s,%s::jsonb)
            ON CONFLICT (session_id) DO UPDATE SET
                final_trust_score = EXCLUDED.final_trust_score,
                integrity_tag = EXCLUDED.integrity_tag,
                vision_telemetry = EXCLUDED.vision_telemetry,
                voice_biometrics = EXCLUDED.voice_biometrics,
                behavioral_cadence = EXCLUDED.behavioral_cadence,
                action_taken = EXCLUDED.action_taken,
                scorecard = EXCLUDED.scorecard,
                updated_at = NOW()
            """,
            (
                str(uuid.uuid4()),
                session_id,
                report["final_trust_score"],
                report["integrity_tag"],
                json.dumps(report["vision_telemetry"]),
                json.dumps(report["voice_biometrics"]),
                json.dumps(report["behavioral_cadence"]),
                report["action_taken"],
                json.dumps(report),
            ),
        )
    conn.commit()


def _is_forfeited(conn: Any, session_id: str) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT status FROM interview_sessions WHERE id = %s", (session_id,))
        row = cur.fetchone()
    return bool(row) and str(row[0]) == "forfeited"


def _expected_audio_from_payload(data: dict[str, Any]) -> int:
    scores = data.get("scores")
    if isinstance(scores, list) and scores:
        return len(scores)
    for key in ("total_questions", "totalQuestions", "question_count"):
        raw = data.get(key)
        if isinstance(raw, int) and raw > 0:
            return raw
        if isinstance(raw, str) and raw.isdigit():
            return int(raw)
    return 0


def _scan_second_voice(
    auditor: VoiceprintAuditor,
    downloaded: list[tuple[int, str, Path]],
    voice: dict[str, Any],
    proctoring: dict[str, Any],
) -> dict[str, Any]:
    """Sliding second-speaker scan over each usable answer (see second_voice.py)."""
    reference_qi = voice.get("reference_question_index")
    starts: dict[int, int] = proctoring.get("media_start_by_question") or {}
    answer_starts: dict[int, int] = proctoring.get("answer_start_by_question") or {}
    tts_windows: list[tuple[int, int]] = proctoring.get("tts_windows") or []
    reference = None
    answers: list[AnswerAudio] = []
    for q_idx, _s3, path in downloaded:
        audio, _reason = auditor._load_usable(path)
        if audio is None:
            continue
        if q_idx == reference_qi:
            reference = audio
        real_start = answer_starts.get(q_idx)
        offset = real_start if real_start is not None else starts.get(q_idx)
        excluded: list[tuple[int, int]] = []
        # Echo exclusion needs the real answer start: the chunk placeholder
        # sits up to ~30 s early, so its windows land on candidate speech.
        if real_start is not None:
            length_ms = int(audio.size * 1000 / TARGET_SR)
            excluded = [
                (max(0, s - real_start), e - real_start)
                for s, e in tts_windows
                if s < real_start + length_ms and e > real_start
            ]
        answers.append(
            AnswerAudio(
                question_index=q_idx,
                audio=audio,
                recording_offset_ms=offset,
                excluded_ms=excluded,
            )
        )
    if voice.get("status") != "COMPLETED":
        reference = None  # no trustworthy reference voice
    try:
        return detect_second_voice(
            answers,
            reference,
            auditor.embed,
            has_speaker_model=auditor.has_onnx_model,
        )
    except Exception as exc:  # noqa: BLE001 — evidence scan must not fail the audit
        logger.warning("second_voice scan failed: %s", exc)
        return {"status": "UNVERIFIED", "reason": f"error: {exc}", "episodes": []}


def audit_session(
    session_id: str,
    *,
    minio_client: Minio,
    bucket: str,
    auditor: VoiceprintAuditor,
    conn: Any,
    artifacts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    artifacts = artifacts or _fetch_session_artifacts(conn, session_id)
    vision = _aggregate_vision(artifacts["signals"])
    cadence = _aggregate_cadence(artifacts["qa"])
    proctoring = fetch_proctoring_context(conn, session_id)

    audio_paths: list[tuple[int, str]] = []
    for question_index, path, _fb in artifacts["qa"]:
        if path:
            audio_paths.append((int(question_index), str(path)))

    skipped_meta = {
        "verification": "UNVERIFIED",
        "embedder": auditor.embedder,
        "embedder_type": auditor.embedder_type,
        "disclaimer": auditor.disclaimer,
    }
    voice: dict[str, Any]
    second_voice: dict[str, Any]
    with tempfile.TemporaryDirectory(prefix="integrity_") as tmp:
        downloaded: list[tuple[int, str, Path]] = []
        for q_idx, s3_path in audio_paths:
            bkt, key = parse_s3_path(s3_path, bucket)
            dest = Path(tmp) / f"q{q_idx}.wav"
            try:
                download_minio_object(minio_client, bkt, key, dest)
                downloaded.append((q_idx, s3_path, dest))
            except Exception as exc:  # noqa: BLE001
                logger.warning("Skip download session=%s q=%s: %s", session_id, q_idx, exc)

        if len(audio_paths) < 2:
            voice = {"status": "SKIPPED_INSUFFICIENT_AUDIO", **skipped_meta}
        else:
            baseline, turns = _select_baseline_and_turns(downloaded)
            if baseline is None or not turns:
                status = (
                    "SKIPPED_NO_VALID_BASELINE"
                    if baseline is None
                    else "SKIPPED_INSUFFICIENT_AUDIO"
                )
                voice = {"status": status, **skipped_meta}
            else:
                voice = auditor.verify_session_integrity(
                    baseline,
                    turns,
                    question_index_by_path={str(p): q for q, _s3, p in downloaded},
                )
        second_voice = _scan_second_voice(auditor, downloaded, voice, proctoring)

    persist_second_voice_events(conn, session_id, second_voice)
    report = build_integrity_report(
        session_id=session_id,
        vision=vision,
        voice=voice,
        cadence=cadence,
        proctoring=proctoring,
        second_voice=second_voice,
    )
    _upsert_report(conn, session_id, report)
    logger.info(
        "Integrity report session=%s tag=%s trust=%.2f",
        session_id,
        report["integrity_tag"],
        report["final_trust_score"],
    )
    return report


def _configure_logging() -> None:
    """Idempotent; must run before the auditor is built so model-load logs show."""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )


class IntegrityAuditWorker:
    def __init__(self) -> None:
        self._stop = threading.Event()
        brokers = os.environ.get("KAFKA_BROKERS", "kafka:9092")
        self._brokers = brokers
        self._bucket = os.environ.get("MINIO_BUCKET", "interview-platform")
        self._minio = minio_client_from_env()
        self._auditor = VoiceprintAuditor()

    def stop(self) -> None:
        self._stop.set()

    def run_forever(self) -> None:
        _configure_logging()
        logger.info("Integrity audit worker starting (topic=%s)", TOPIC)
        health = WorkerHealthServer(int(os.environ.get("WORKER_HEALTH_PORT", "8091")))
        health.start()
        heartbeat = WorkerHeartbeat(HEARTBEAT_WORKER_NAME, _db_connect)
        heartbeat.start()
        try:
            self._run_forever()
        finally:
            heartbeat.stop()
            health.stop()

    def _run_forever(self) -> None:
        try:
            conn = _db_connect()
            try:
                _ensure_integrity_schema(conn)
                logger.info("integrity_reports schema ensured")
            finally:
                conn.close()
        except Exception as exc:  # noqa: BLE001
            logger.error("Failed to ensure integrity_reports schema: %s", exc)
        while not self._stop.is_set():
            try:
                self._consume_loop()
            except Exception as exc:  # noqa: BLE001
                logger.error("Integrity worker loop error: %s", exc)
                self._stop.wait(RECONNECT_DELAY_SECONDS)

    def _consume_loop(self) -> None:
        SettledWorkerConsumer(
            name="integrity-audit",
            topics=[TOPIC, FORFEIT_TRIGGER_TOPIC],
            group_id=GROUP_ID,
            brokers=self._brokers,
            handle=self._handle_message,
            stop_event=self._stop,
            max_poll_interval_ms=MAX_POLL_INTERVAL_MS,
        ).run()

    def _handle_message(self, message: Any) -> None:
        """Audit one session; raising makes the shared loop retry / dead-letter."""
        session_id, data = unwrap_session_event(message.value)
        topic = getattr(message, "topic", TOPIC)
        if not session_id:
            raise PermanentMessageError(f"{topic} without sessionId")

        expected_audio = _expected_audio_from_payload(data)
        conn = _db_connect()
        try:
            _ensure_integrity_schema(conn)
            if topic == FORFEIT_TRIGGER_TOPIC and not _is_forfeited(conn, session_id):
                # Completed sessions are audited from session.completed.
                return
            artifacts = wait_for_session_artifacts(
                conn,
                session_id,
                expected_audio=expected_audio,
            )
            if _count_ready_audio(artifacts["qa"]) == 0:
                logger.warning(
                    "[Audit Latch] No WAV paths for %s after retries; writing SKIPPED report",
                    session_id,
                )
            audit_session(
                session_id,
                minio_client=self._minio,
                bucket=self._bucket,
                auditor=self._auditor,
                conn=conn,
                artifacts=artifacts,
            )
            logger.info("[Audit Worker] Audited session %s", session_id)
        finally:
            conn.close()


def main() -> None:
    _configure_logging()
    worker = IntegrityAuditWorker()

    def _handle(signum: int, _frame: object) -> None:
        logger.info("Received signal %s — stopping integrity worker", signum)
        worker.stop()

    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)
    worker.run_forever()


if __name__ == "__main__":
    main()
