"""Heuristic offline transcript write-back for interview_qa.answer_text."""

from __future__ import annotations

# Persistence/event boundary for offline answer transcripts.

import json
import logging
import re
from typing import Any

from infrastructure.unit_of_work import unit_of_work
from messaging.offline_ready import (  # noqa: F401 - re-exported for scripts/tests
    JsonValueSerializer,
    publish_offline_ready,
)

from .transcript_repository import (
    count_answers_with_audio_and_decision,
    fetch_answer_for_write_back,
    mark_live_transcript_kept,
    set_transcript_source_if_unset,
    update_answer_text,
)

logger = logging.getLogger(__name__)


_TOKEN = re.compile(r"[^\wÀ-ỹ]+", re.UNICODE)


def normalize_transcript(text: str) -> str:
    cleaned = (text or "").casefold()
    cleaned = re.sub(r"[^\wÀ-ỹ\s]+", " ", cleaned, flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def token_count(text: str) -> int:
    return len([t for t in _TOKEN.split(normalize_transcript(text)) if len(t) > 1])


def should_prefer_offline(live: str, offline: str) -> bool:
    """Prefer full-WAV offline when non-empty and at least as informative as live."""
    o = (offline or "").strip()
    if not o or re.search(r"\b(?:subscribe|video|like\s*(?:and|&)\s*share)\b", o, re.I):
        return False
    live_text = (live or "").strip()
    if not live_text:
        return True
    offline_tokens, live_tokens = token_count(o), token_count(live_text)
    shared_tokens = set(filter(None, _TOKEN.split(normalize_transcript(o)))) & set(
        filter(None, _TOKEN.split(normalize_transcript(live_text)))
    )
    if live_tokens >= 3 and not shared_tokens:
        return False
    if offline_tokens >= live_tokens:
        return True
    # Offline may be cleaner/shorter but still usable.
    return offline_tokens >= max(3, int(live_tokens * 0.6))


def write_back_answer_text(
    conn,
    *,
    session_id: str,
    question_index: int,
    offline_text: str,
) -> bool:
    """Update interview_qa when offline wins; store live copy under feedback."""
    offline = (offline_text or "").strip()
    if not offline:
        return False
    row = fetch_answer_for_write_back(conn, session_id, question_index)
    if not row:
        return False
    qa_id, live_text, feedback = row[0], row[1] or "", row[2]
    question, candidate_name, cv_data, jd_text, competencies = row[3:]
    candidate = offline
    source = "offline"
    confidence: float | None = None
    if not should_prefer_offline(str(live_text), offline):
        from .transcript_adjudication import adjudicate_transcript

        decision = adjudicate_transcript(
            live=str(live_text),
            offline=offline,
            question=str(question or ""),
            candidate_name=str(candidate_name or ""),
            cv_and_jd_context="\n".join(
                str(value or "") for value in (cv_data, jd_text, competencies)
            ),
        )
        if decision and decision.source in {"offline", "llm_adjudicated"}:
            candidate, source, confidence = (
                decision.text,
                decision.source,
                decision.confidence,
            )
        else:
            candidate = ""
    if not candidate:
        with unit_of_work(conn):
            mark_live_transcript_kept(conn, qa_id, offline)
        return False

    fb: dict[str, Any] = {}
    if isinstance(feedback, dict):
        fb = dict(feedback)
    elif isinstance(feedback, str) and feedback.strip():
        try:
            parsed = json.loads(feedback)
            if isinstance(parsed, dict):
                fb = parsed
        except json.JSONDecodeError:
            fb = {}
    fb["answer_text_live"] = str(live_text or "")
    fb["answer_text_offline"] = offline
    fb["transcript_source"] = source
    if confidence is not None:
        fb["transcript_adjudication"] = {
            "confidence": confidence,
            "mode": "bounded_glossary_repair",
        }
    with unit_of_work(conn):
        update_answer_text(conn, qa_id, candidate, json.dumps(fb))
    logger.info(
        "Offline write-back session=%s q=%s chars=%d",
        session_id,
        question_index,
        len(offline),
    )
    return True


def mark_offline_attempted(
    conn,
    *,
    session_id: str,
    question_index: int,
    source: str = "offline_failed",
) -> None:
    """Mark a QA row so the Temporal gate does not wait forever."""
    with unit_of_work(conn):
        set_transcript_source_if_unset(conn, session_id, question_index, source)


def session_offline_ready(conn, session_id: str) -> bool:
    """True when every answer with audio has an offline decision recorded."""
    row = count_answers_with_audio_and_decision(conn, session_id)
    if not row:
        return True
    with_audio, decided = int(row[0] or 0), int(row[1] or 0)
    return with_audio == 0 or decided >= with_audio


def maybe_emit_offline_ready(conn, session_id: str) -> bool:
    if not session_offline_ready(conn, session_id):
        return False
    publish_offline_ready(session_id)
    return True
