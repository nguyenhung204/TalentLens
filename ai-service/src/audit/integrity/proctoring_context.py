"""Proctoring evidence the integrity audit reads besides audio and vision.

Every query is tolerant: a volume without migration 43 (or an aborted
transaction) degrades to empty evidence instead of failing the audit.
"""

from __future__ import annotations

from typing import Any

from .repository import (
    fetch_answer_starts,
    fetch_client_episode_totals,
    fetch_first_video_start_by_question,
    fetch_interrupt_reasons,
    fetch_session_status_and_capture_flags,
    fetch_tts_windows,
)


def fetch_proctoring_context(conn: Any, session_id: str) -> dict[str, Any]:
    """Interrupts, client proctoring episodes, capture flags and timeline hints."""
    session_rows = fetch_session_status_and_capture_flags(conn, session_id)
    status = str(session_rows[0][0]) if session_rows else None
    flags = list(session_rows[0][1] or []) if session_rows else []

    interrupts = fetch_interrupt_reasons(conn, session_id)
    reasons: set[str] = set()
    for (row_reasons,) in interrupts:
        for reason in row_reasons or []:
            reasons.add(str(reason))

    episode_rows = fetch_client_episode_totals(conn, session_id)
    episodes = {
        str(t): {"count": int(n or 0), "duration_ms": int(d or 0)}
        for t, n, d in episode_rows
    }

    # First camera chunk of the question: a placeholder / estimate only (the
    # chunk begins while the question is still being spoken). Display offset.
    starts = fetch_first_video_start_by_question(conn, session_id)
    # Real answer start sampled by the browser when the mic opened (migration
    # 48). Only this may anchor TTS echo exclusion inside the answer WAV.
    answer_starts = fetch_answer_starts(conn, session_id)
    tts = fetch_tts_windows(conn, session_id)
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
