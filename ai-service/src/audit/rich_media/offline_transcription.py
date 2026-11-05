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


_SENTENCE_BREAK = re.compile(r"(?<=[.!?])\s+|\n+")
# A live sentence counts as lost when fewer than this share of its tokens
# survive in the replacement text. ASR corrections swap a few words and keep
# well above this; a dropped sentence or clause falls far below it.
_MIN_SENTENCE_COVERAGE = 0.7


def _token_set(text: str) -> set[str]:
    return {t for t in _TOKEN.split(normalize_transcript(text)) if len(t) > 1}


def drops_live_sentence(
    live: str, replacement: str, min_coverage: float = _MIN_SENTENCE_COVERAGE
) -> bool:
    """True when ``replacement`` would lose a sentence the candidate said live.

    Offline STT can miss speech, so a shorter offline text must never overwrite
    the stored answer if a whole live sentence has no counterpart in it. Wording
    differences inside a sentence (ASR fixes, filler words, de-duplicated
    repeats) keep most tokens and are not treated as a loss.
    """
    kept = _token_set(replacement)
    for sentence in _SENTENCE_BREAK.split(live or ""):
        tokens = _token_set(sentence)
        if tokens and len(tokens & kept) / len(tokens) < min_coverage:
            return True
    return False


_MARKETING = re.compile(r"\b(?:subscribe|video|like\s*(?:and|&)\s*share)\b", re.I)


def offline_is_plausible(live: str, offline: str) -> bool:
    """False for empty, marketing-hallucinated or unrelated offline text."""
    o = (offline or "").strip()
    if not o or _MARKETING.search(o):
        return False
    live_text = (live or "").strip()
    if not live_text:
        return True
    shared_tokens = set(filter(None, _TOKEN.split(normalize_transcript(o)))) & set(
        filter(None, _TOKEN.split(normalize_transcript(live_text)))
    )
    return not (token_count(live_text) >= 3 and not shared_tokens)


def should_prefer_offline(live: str, offline: str) -> bool:
    """Prefer full-WAV offline when plausible and it keeps every live sentence."""
    if not offline_is_plausible(live, offline):
        return False
    live_text = (live or "").strip()
    # Never trade a whole live sentence for a cleaner-looking offline text.
    return not live_text or not drops_live_sentence(live_text, offline.strip())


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
    mode = "bounded_glossary_repair"
    context = "\n".join(str(value or "") for value in (cv_data, jd_text, competencies))
    from .transcript_merge import merge_transcripts

    # First choice: reconcile both versions into one readable transcript. The
    # merge is validated (no lost sentence, no invented word/number) or dropped.
    decision = merge_transcripts(
        live=str(live_text),
        offline=offline,
        question=str(question or ""),
        candidate_name=str(candidate_name or ""),
        cv_and_jd_context=context,
    )
    if not decision and not should_prefer_offline(str(live_text), offline):
        from .transcript_adjudication import adjudicate_transcript

        decision = adjudicate_transcript(
            live=str(live_text),
            offline=offline,
            question=str(question or ""),
            candidate_name=str(candidate_name or ""),
            cv_and_jd_context=context,
        )
        if not decision or decision.source not in {"offline", "llm_adjudicated"}:
            candidate = ""
            decision = None
    if decision:
        candidate, source, confidence, mode = (
            decision.text,
            decision.source,
            decision.confidence,
            decision.mode,
        )
    # No candidate (offline or LLM-adjudicated) may replace the live answer when
    # it would lose a whole live sentence. Glossary repairs are one-for-one, so a
    # repaired live text keeps its sentences and passes.
    # (A semantic merge is validated on its own, tolerating garbled live words.)
    if candidate and mode != "semantic_merge" and drops_live_sentence(str(live_text), candidate):
        logger.warning(
            "Offline write-back kept live transcript session=%s q=%s: candidate "
            "would drop a live sentence",
            session_id,
            question_index,
        )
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
            "mode": mode,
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
