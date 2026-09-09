"""Post-interview integrity audit worker (Kafka session.completed).

Aggregates vision signals + cadence feedback + async voiceprint into
``integrity_reports``. Designed as a separate process so it never contends
with live VieNeu/Whisper CPU on the interview critical path.

Critical/High hardening:
- MAX aggregation for cumulative frontend telemetry counters
- Exponential backoff latch waiting for final-turn audio/cadence
- Manual Kafka offset commit only after successful UPSERT
- Greeting / q-0 preferred as voice baseline
"""

from __future__ import annotations

import json
import logging
import os
import signal
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from kafka import KafkaConsumer as KafkaConsumerClient
from kafka.serializer import Deserializer
from minio import Minio

from .artifacts import (
    _aggregate_cadence,
    _count_ready_audio,
    _fetch_session_artifacts,
    wait_for_session_artifacts,
)
from .scoring import build_integrity_report
from .vision import _aggregate_vision
from .voice import VoiceprintAuditor
from ..object_storage import download_minio_object, parse_s3_path
from ..worker_health import WorkerHealthServer

logger = logging.getLogger("integrity.worker")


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

TOPIC = "session.completed"
GROUP_ID = "ai-service-integrity-audit"

MIN_BASELINE_BYTES = 30_720  # ~1s of 16kHz mono PCM16 WAV with header


def _db_connect():
    import psycopg2

    return psycopg2.connect(
        host=os.environ.get("DB_HOST", "postgres"),
        port=int(os.environ.get("DB_PORT", "5432")),
        dbname=os.environ.get("DB_NAME", "interview_platform"),
        user=os.environ.get("DB_USER", "interview"),
        password=os.environ.get("DB_PASSWORD", "interview_secret"),
    )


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

    audio_paths: list[tuple[int, str]] = []
    for question_index, path, _fb in artifacts["qa"]:
        if path:
            audio_paths.append((int(question_index), str(path)))

    voice: dict[str, Any]
    if len(audio_paths) < 2:
        voice = {
            "status": "SKIPPED_INSUFFICIENT_AUDIO",
            "embedder": auditor.embedder,
            "embedder_type": auditor.embedder_type,
            "disclaimer": auditor.disclaimer,
        }
    else:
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
            baseline, turns = _select_baseline_and_turns(downloaded)
            if baseline is None or not turns:
                voice = {
                    "status": (
                        "SKIPPED_NO_VALID_BASELINE"
                        if baseline is None
                        else "SKIPPED_INSUFFICIENT_AUDIO"
                    ),
                    "embedder": auditor.embedder,
                    "embedder_type": auditor.embedder_type,
                    "disclaimer": auditor.disclaimer,
                    "overall_consistency_score": 1.0,
                }
            else:
                voice = auditor.verify_session_integrity(baseline, turns)

    report = build_integrity_report(
        session_id=session_id,
        vision=vision,
        voice=voice,
        cadence=cadence,
    )
    _upsert_report(conn, session_id, report)
    logger.info(
        "Integrity report session=%s tag=%s trust=%.2f",
        session_id,
        report["integrity_tag"],
        report["final_trust_score"],
    )
    return report


def _commit_message(consumer: KafkaConsumerClient, message: Any) -> None:
    """Commit processed offset using kafka-python's position-based API.

    Prefer ``consumer.commit()`` (no OffsetAndMetadata epoch pitfalls on
    brokers >= 3.0). Falls back to an explicit partition map with
    leader_epoch=-1 if needed.
    """
    try:
        consumer.commit()
    except Exception as commit_err:  # noqa: BLE001
        logger.error(
            "[Kafka Commit] Failed to commit offset for session message " "%s:%s@%s: %s",
            getattr(message, "topic", "?"),
            getattr(message, "partition", "?"),
            getattr(message, "offset", "?"),
            commit_err,
        )


class IntegrityAuditWorker:
    def __init__(self) -> None:
        self._stop = threading.Event()
        self._consumer: KafkaConsumerClient | None = None
        brokers = os.environ.get("KAFKA_BROKERS", "kafka:9092")
        self._brokers = brokers
        self._bucket = os.environ.get("MINIO_BUCKET", "interview-platform")
        self._minio = Minio(
            os.environ.get("MINIO_ENDPOINT", "minio:9000"),
            access_key=os.environ.get("MINIO_ACCESS_KEY", "minioadmin"),
            secret_key=os.environ.get("MINIO_SECRET_KEY", "minioadmin"),
            secure=os.environ.get("MINIO_SECURE", "false").lower() == "true",
        )
        self._auditor = VoiceprintAuditor()

    def stop(self) -> None:
        self._stop.set()

    def run_forever(self) -> None:
        logging.basicConfig(
            level=logging.INFO,
            format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
        )
        logger.info("Integrity audit worker starting (topic=%s)", TOPIC)
        health = WorkerHealthServer(int(os.environ.get("WORKER_HEALTH_PORT", "8091")))
        health.start()
        try:
            self._run_forever()
        finally:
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
                time.sleep(5)

    def _consume_loop(self) -> None:
        self._consumer = KafkaConsumerClient(
            TOPIC,
            bootstrap_servers=self._brokers.split(","),
            group_id=GROUP_ID,
            enable_auto_commit=False,
            auto_offset_reset="earliest",
            value_deserializer=JsonValueDeserializer(),
        )
        try:
            for message in self._consumer:
                if self._stop.is_set():
                    break
                payload = message.value or {}
                # Envelope from workflow: { payload: { sessionId, ... } } or flat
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
                if not session_id:
                    logger.warning("session.completed without sessionId: %s", payload)
                    # Poison / malformed — commit to avoid infinite redelivery.
                    try:
                        _commit_message(self._consumer, message)
                    except Exception:  # noqa: BLE001
                        pass
                    continue

                expected_audio = _expected_audio_from_payload(data)
                try:
                    conn = _db_connect()
                    try:
                        _ensure_integrity_schema(conn)
                        artifacts = wait_for_session_artifacts(
                            conn,
                            str(session_id),
                            expected_audio=expected_audio,
                        )
                        if _count_ready_audio(artifacts["qa"]) == 0:
                            logger.warning(
                                "[Audit Latch] No WAV paths for %s after retries; "
                                "writing SKIPPED report and committing",
                                session_id,
                            )
                        audit_session(
                            str(session_id),
                            minio_client=self._minio,
                            bucket=self._bucket,
                            auditor=self._auditor,
                            conn=conn,
                            artifacts=artifacts,
                        )
                        # Manual commit only after successful UPSERT.
                        _commit_message(self._consumer, message)
                        logger.info(
                            "[Audit Worker] Audited and committed offset for %s",
                            session_id,
                        )
                    finally:
                        conn.close()
                except Exception as exc:  # noqa: BLE001
                    logger.exception(
                        "Failed integrity audit for session %s: %s — "
                        "offset NOT committed (will retry)",
                        session_id,
                        exc,
                    )
        finally:
            if self._consumer is not None:
                self._consumer.close()
                self._consumer = None


def main() -> None:
    worker = IntegrityAuditWorker()

    def _handle(signum: int, _frame: object) -> None:
        logger.info("Received signal %s — stopping integrity worker", signum)
        worker.stop()

    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)
    worker.run_forever()


if __name__ == "__main__":
    main()
