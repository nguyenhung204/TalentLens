"""Session artifact latch — wait for late audio/cadence after session.completed."""

from __future__ import annotations

# Shared artifact-readiness policy for the integrity worker.

import json
import logging
import os
import time
from typing import Any

logger = logging.getLogger("integrity.worker")

# Latch: wait for late audio.assembled / cadence merge after session.completed.
LATCH_MAX_RETRIES = int(os.environ.get("INTEGRITY_LATCH_MAX_RETRIES", "5"))
LATCH_INITIAL_WAIT_SEC = float(os.environ.get("INTEGRITY_LATCH_WAIT_SEC", "1.0"))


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
