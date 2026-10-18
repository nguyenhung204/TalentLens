"""Proctoring evidence the integrity audit reads besides audio and vision.

Every query is tolerant: a volume without migration 43 (or an aborted
transaction) degrades to empty evidence instead of failing the audit.
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("integrity.worker")


def _query(conn: Any, sql: str, params: tuple) -> list[tuple]:
    try:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return list(cur.fetchall())
    except Exception as exc:  # noqa: BLE001
        logger.info("integrity evidence query skipped: %s", exc)
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        return []


def fetch_proctoring_context(conn: Any, session_id: str) -> dict[str, Any]:
    """Interrupts, client proctoring episodes, capture flags and timeline hints."""
    session_rows = _query(
        conn,
        "SELECT status, capture_flags FROM interview_sessions WHERE id = %s",
        (session_id,),
    )
    if not session_rows:
        session_rows = _query(
            conn, "SELECT status, NULL FROM interview_sessions WHERE id = %s", (session_id,)
        )
    status = str(session_rows[0][0]) if session_rows else None
    flags = list(session_rows[0][1] or []) if session_rows else []

    interrupts = _query(
        conn,
        "SELECT reasons FROM session_interrupt_events WHERE session_id = %s",
        (session_id,),
    )
    reasons: set[str] = set()
    for (row_reasons,) in interrupts:
        for reason in row_reasons or []:
            reasons.add(str(reason))

    episode_rows = _query(
        conn,
        """
        SELECT type, COUNT(*), COALESCE(SUM(duration_ms), 0)
        FROM proctoring_events
        WHERE session_id = %s AND source = 'client'
        GROUP BY type
        """,
        (session_id,),
    )
    episodes = {
        str(t): {"count": int(n or 0), "duration_ms": int(d or 0)}
        for t, n, d in episode_rows
    }

    # First camera chunk of the question: a placeholder / estimate only (the
    # chunk begins while the question is still being spoken). Display offset.
    starts = _query(
        conn,
        """
        SELECT question_index, MIN(start_ms)
        FROM interview_media
        WHERE session_id = %s AND media_type = 'video'
        GROUP BY question_index
        """,
        (session_id,),
    )
    # Real answer start sampled by the browser when the mic opened (migration
    # 48). Only this may anchor TTS echo exclusion inside the answer WAV.
    answer_starts = _query(
        conn,
        """
        SELECT question_index, answer_start_ms
        FROM interview_qa
        WHERE session_id = %s AND answer_start_ms IS NOT NULL
        """,
        (session_id,),
    )
    tts = _query(
        conn,
        """
        SELECT start_ms, end_ms FROM interview_media
        WHERE session_id = %s AND media_type = 'tts'
        ORDER BY start_ms
        """,
        (session_id,),
    )
    return {
        "session_status": status,
        "capture_flags": sorted(set(flags)),
        "interrupt_count": len(interrupts),
        "interrupt_reasons": sorted(reasons),
        "episodes": episodes,
        "media_start_by_question": {int(q): int(s or 0) for q, s in starts},
        "answer_start_by_question": {
            int(q): max(0, int(s)) for q, s in answer_starts if s is not None
        },
        "tts_windows": [(int(s or 0), int(e or 0)) for s, e in tts],
    }
