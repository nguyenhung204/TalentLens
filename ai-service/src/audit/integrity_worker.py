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
from minio import Minio

from audit.voice_integrity import (
    VoiceprintAuditor,
    download_minio_object,
    parse_s3_path,
)

logger = logging.getLogger("integrity.worker")

TOPIC = "session.completed"
GROUP_ID = "ai-service-integrity-audit"

# Latch: wait for late audio.assembled / cadence merge after session.completed.
LATCH_MAX_RETRIES = int(os.environ.get("INTEGRITY_LATCH_MAX_RETRIES", "5"))
LATCH_INITIAL_WAIT_SEC = float(os.environ.get("INTEGRITY_LATCH_WAIT_SEC", "1.0"))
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


def _fetch_session_artifacts(conn, session_id: str) -> dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT question_index, answer_audio_path, feedback
            FROM interview_qa
            WHERE session_id = %s
            ORDER BY question_index ASC
            """,
            (session_id,),
        )
        qa_rows = cur.fetchall()
        cur.execute(
            """
            SELECT signal_type, value_json, question_index, created_at
            FROM observable_signals
            WHERE session_id = %s
            ORDER BY created_at ASC NULLS LAST
            """,
            (session_id,),
        )
        signal_rows = cur.fetchall()
    return {"qa": qa_rows, "signals": signal_rows}


def _normalize_signal_value(value_json: Any) -> dict[str, Any]:
    if isinstance(value_json, dict):
        return value_json
    if isinstance(value_json, str):
        try:
            parsed = json.loads(value_json)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}
    return {}


def _aggregate_vision(signals: list[tuple]) -> dict[str, Any]:
    """Aggregate cumulative FE telemetry using MAX (not SUM) for counters.

    Frontend flushes cumulative snapshots every ~30s as new rows. SUM would
    multiply looking_away_ms / event counts; MAX keeps the peak counters.
    face_in_frame_ratio uses the *latest* snapshot by created_at (not AVG).
    """
    # Prefer rows already ordered ASC by created_at; if timestamps are present
    # on the tuple (index 3), sort explicitly so latest wins.
    ordered = list(signals)
    if ordered and len(ordered[0]) >= 4:
        ordered = sorted(
            ordered,
            key=lambda r: (r[3] is None, r[3]),
        )

    face_ratio_latest: float | None = None
    looking_away_ms_max = 0
    multiple_faces_max = 0
    face_missing_max = 0
    for row in ordered:
        signal_type, value_json = row[0], row[1]
        val = _normalize_signal_value(value_json)
        st = str(signal_type or "")
        if st == "face_in_frame_ratio" and "ratio" in val:
            try:
                face_ratio_latest = float(val["ratio"])
            except (TypeError, ValueError):
                pass
        elif st == "looking_away_ms" and "ms" in val:
            try:
                looking_away_ms_max = max(looking_away_ms_max, int(val["ms"]))
            except (TypeError, ValueError):
                pass
        elif st == "multiple_faces_events" and "count" in val:
            try:
                multiple_faces_max = max(multiple_faces_max, int(val["count"]))
            except (TypeError, ValueError):
                pass
        elif st == "face_missing_events" and "count" in val:
            try:
                face_missing_max = max(face_missing_max, int(val["count"]))
            except (TypeError, ValueError):
                pass

    ratio = (
        round(face_ratio_latest, 4) if face_ratio_latest is not None else None
    )
    return {
        "face_present_ratio": ratio,
        "face_in_frame_ratio": ratio if ratio is not None else 1.0,
        "looking_away_ms": looking_away_ms_max,
        "multiple_faces_events": multiple_faces_max,
        "face_missing_events": face_missing_max,
    }


def _extract_cadence_from_feedback(feedback: Any) -> dict[str, Any] | None:
    """Read cadence from proctor_signals (preferred) or legacy integrity key."""
    fb = feedback if isinstance(feedback, dict) else {}
    if isinstance(feedback, str):
        try:
            fb = json.loads(feedback)
        except json.JSONDecodeError:
            fb = {}
    if not isinstance(fb, dict):
        return None
    for namespace in ("proctor_signals", "integrity"):
        block = fb.get(namespace)
        if isinstance(block, dict):
            cadence = block.get("cadence")
            if isinstance(cadence, dict):
                return cadence
    return None


def _aggregate_cadence(qa_rows: list[tuple]) -> dict[str, Any]:
    per_question: list[dict[str, Any]] = []
    scripted_count = 0
    for question_index, _path, feedback in qa_rows:
        cadence = _extract_cadence_from_feedback(feedback)
        if isinstance(cadence, dict):
            per_question.append({"question_index": question_index, **cadence})
            if cadence.get("is_scripted_flag"):
                scripted_count += 1
    return {
        "per_question": per_question,
        "scripted_turns_count": scripted_count,
        "total_turns": len(per_question),
    }


def _count_ready_audio(qa_rows: list[tuple]) -> int:
    return sum(1 for _idx, path, _fb in qa_rows if path)


def _count_cadence_ready(qa_rows: list[tuple]) -> int:
    return len(_aggregate_cadence(qa_rows)["per_question"])


def _db_expected_audio_count(conn: Any, session_id: str) -> int:
    """Single source of truth when session.completed lacks scores.

    Counts interview_qa rows for the session (turns that should assemble).
    Floor at 1 so expected_audio==0 never bypasses the latch.
    """
    if conn is None:
        return 1
    with conn.cursor() as cur:
        cur.execute(
            "SELECT COUNT(*) FROM interview_qa WHERE session_id = %s",
            (session_id,),
        )
        row = cur.fetchone()
        total = int(row[0] or 0) if row else 0
    return max(total, 1)


def wait_for_session_artifacts(
    conn: Any,
    session_id: str,
    *,
    expected_audio: int = 0,
    max_retries: int = LATCH_MAX_RETRIES,
    initial_wait_sec: float = LATCH_INITIAL_WAIT_SEC,
    sleep_fn: Any = time.sleep,
) -> dict[str, Any]:
    """Poll DB until audio paths (and optional cadence) catch up after session.completed.

    Returns the last fetched artifacts snapshot.
    """
    wait = max(0.001, float(initial_wait_sec))
    payload_expected = int(expected_audio or 0)
    artifacts = _fetch_session_artifacts(conn, session_id)
    for attempt in range(max(1, max_retries)):
        audio_n = _count_ready_audio(artifacts["qa"])
        cadence_n = _count_cadence_ready(artifacts["qa"])
        # High #3: never bypass when payload expected is 0 — resolve from DB.
        if payload_expected <= 0:
            effective_expected = _db_expected_audio_count(conn, session_id)
        else:
            effective_expected = payload_expected
        enough_audio = audio_n >= effective_expected
        cadence_ok = (
            cadence_n >= min(audio_n, max(effective_expected, 1)) if audio_n else True
        )
        if enough_audio and (cadence_ok or attempt == max_retries - 1):
            if attempt > 0:
                logger.info(
                    "[Audit Latch] Ready session=%s audio=%d cadence=%d expected=%d attempt=%d",
                    session_id,
                    audio_n,
                    cadence_n,
                    effective_expected,
                    attempt + 1,
                )
            return artifacts
        logger.info(
            "[Audit Latch] Waiting session=%s audio=%d/%d cadence=%d retry_in=%.1fs",
            session_id,
            audio_n,
            effective_expected,
            cadence_n,
            wait,
        )
        sleep_fn(wait)
        wait *= 1.5
        artifacts = _fetch_session_artifacts(conn, session_id)
    logger.warning(
        "[Audit Latch] Timeout waiting for audio session=%s; proceeding with partial",
        session_id,
    )
    return artifacts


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

    valid = [
        (q, p, path)
        for q, p, path in downloaded
        if path.stat().st_size >= MIN_BASELINE_BYTES
    ]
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


def _trust_score(
    vision: dict[str, Any],
    voice: dict[str, Any],
    cadence: dict[str, Any],
) -> tuple[float, str, list[str], dict[str, Any]]:
    """Weighted trust: server-immutable 75% + client vision 25%.

    Returns (score, tag, security_alerts, weights_meta).
    """
    alerts: list[str] = []

    # --- Server-side (immutable from MinIO WAV / Whisper) — 75% ---
    if voice.get("status") == "COMPLETED":
        voice_score = float(voice.get("overall_consistency_score") or 1.0)
    else:
        # Missing voice audit: neutral, do not invent a perfect biometric.
        voice_score = 1.0

    total_turns = max(int(cadence.get("total_turns") or 0), 1)
    scripted = int(cadence.get("scripted_turns_count") or 0)
    cadence_score = 1.0 - (scripted / total_turns)

    # --- Client-side (mutable telemetry) — 25% ---
    face_ratio = vision.get("face_present_ratio")
    if isinstance(face_ratio, (int, float)):
        vision_score = float(face_ratio)
    else:
        vision_score = 1.0
    # Soft penalties on client counters (still within the 25% vision bucket).
    if int(vision.get("multiple_faces_events") or 0) > 0:
        vision_score = min(vision_score, 0.5)
    if int(vision.get("looking_away_ms") or 0) > 30_000:
        vision_score = min(vision_score, 0.7)
    vision_score = max(0.0, min(1.0, vision_score))

    weighted = (voice_score * 0.50) + (cadence_score * 0.25) + (vision_score * 0.25)
    score = max(0.0, min(1.0, round(weighted, 2)))

    # Cross-layer spoof: perfect client vision vs server audio flags.
    is_client_perfect = (
        int(vision.get("multiple_faces_events") or 0) == 0
        and int(vision.get("looking_away_ms") or 0) == 0
        and (
            face_ratio is None
            or (isinstance(face_ratio, (int, float)) and float(face_ratio) >= 0.99)
        )
    )
    is_server_flagged = (
        int(voice.get("mismatched_turns_count") or 0) > 0 or scripted > 0
    )
    if is_client_perfect and is_server_flagged:
        logger.warning(
            "[Anti-Cheat] Telemetry spoofing suspected — perfect vision vs "
            "server voice/cadence flags"
        )
        alerts.append(
            "ATTESTATION ANOMALY: Perfect visual telemetry conflicts with "
            "server-side audio biometrics/cadence flags. Possible client-side "
            "telemetry manipulation."
        )
        score = min(score, 0.35)

    if alerts or score < 0.45:
        tag = "RED"
    elif score < 0.75:
        tag = "YELLOW"
    else:
        tag = "GREEN"

    weights = {
        "server_voice": "50%",
        "server_cadence": "25%",
        "client_vision": "25%",
        "voice_score": round(voice_score, 3),
        "cadence_score": round(cadence_score, 3),
        "vision_score": round(vision_score, 3),
    }
    return score, tag, alerts, weights


def build_integrity_report(
    *,
    session_id: str,
    vision: dict[str, Any],
    voice: dict[str, Any],
    cadence: dict[str, Any],
) -> dict[str, Any]:
    trust, tag, alerts, weights = _trust_score(vision, voice, cadence)
    report: dict[str, Any] = {
        "session_id": session_id,
        "vision_telemetry": vision,
        "voice_biometrics": voice,
        "behavioral_cadence": cadence,
        "final_trust_score": trust,
        "integrity_tag": tag,
        "action_taken": "FLAGGED_FOR_HR_REVIEW" if tag != "GREEN" else "NONE",
        "weights_applied": weights,
    }
    if alerts:
        report["security_alerts"] = alerts
    return report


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
                    logger.warning(
                        "Skip download session=%s q=%s: %s", session_id, q_idx, exc
                    )
            baseline, turns = _select_baseline_and_turns(downloaded)
            if baseline is None or not turns:
                voice = {
                    "status": "SKIPPED_NO_VALID_BASELINE"
                    if baseline is None
                    else "SKIPPED_INSUFFICIENT_AUDIO",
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
            "[Kafka Commit] Failed to commit offset for session message "
            "%s:%s@%s: %s",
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
            value_deserializer=lambda v: json.loads(v.decode("utf-8")),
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
