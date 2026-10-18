"""Fail-closed parsing and response policy for live turn routing."""

from __future__ import annotations

import hashlib
from typing import Any, Sequence

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from pydantic import ValidationError

from .contracts import OverlapHitModel, TopicCandidateModel
from .prompts import ROUTE_BRIDGE_POOL_NEXT, ROUTE_REPEAT_QUESTION_TEMPLATE
from .tool_schema import (
    ROUTE_FALLBACK_SPOKEN,
    ROUTE_META_ACK_SPOKEN,
    ROUTE_META_DECLINE_SPOKEN,
    ROUTE_META_REANCHOR,
    ROUTE_REASON_MAX_WORDS,
)

FOLLOW_UP_CONFIDENCE_DIRECT = 0.85
FOLLOW_UP_CONFIDENCE_CONFIRM = 0.60


def evidence_in_answer(evidence: str, answer: str) -> bool:
    ev = " ".join((evidence or "").casefold().split())
    ans = " ".join((answer or "").casefold().split())
    return bool(ev) and ev in ans

def meta_spoken_leaks_concepts(
    text: str, concepts: list[str], current_question: str
) -> bool:
    """True if `text` reveals an EXPECTED_CONCEPT that is not already in the question.

    Used to reject a meta reply that would hint the answer. Concepts already
    present in the question text are allowed (restating the question is fine).
    """
    if not concepts:
        return False
    q = (current_question or "").lower()
    t = (text or "").lower()
    for concept in concepts:
        c = str(concept or "").strip().lower()
        if len(c) < 3:
            continue
        if c in t and c not in q:
            return True
    return False


def compose_meta_spoken(
    *,
    subtype: str,
    llm_spoken: str,
    current_question: str,
    language: str,
    concepts: list[str],
) -> str:
    """Build a safe meta reply: short ack/decline + re-anchor to current question.

    - decline_help: always uses the fixed decline template (never model content).
    - logistics/clarify_question: keeps the model's short ack only when it does not
      leak EXPECTED_CONCEPTS; otherwise falls back to a neutral ack.
    The current question is always re-appended so every meta turn steers back.
    """
    lang = language if language in ("en", "vi") else "en"
    question = (current_question or "").strip()
    reanchor = ROUTE_META_REANCHOR[lang].format(q=question) if question else ""
    ack = (llm_spoken or "").strip()

    if subtype == "decline_help":
        ack = ROUTE_META_DECLINE_SPOKEN[lang]
    elif not ack or meta_spoken_leaks_concepts(ack, concepts, current_question):
        # Empty or content-leaking ack → neutral safe ack (logistics) or none
        # (clarify_question: the re-anchor already restates the question).
        ack = ROUTE_META_ACK_SPOKEN[lang] if subtype == "logistics" else ""

    parts = [p for p in (ack, reanchor) if p]
    composed = " ".join(parts).strip()
    return composed or ROUTE_FALLBACK_SPOKEN[lang]


_ANSWER_SO_FAR_CAP = 280
_PREVIOUS_TOPICS_CAP = 4


def format_previous_topics_block(request: Any) -> str:
    """Render PREVIOUS_TOPICS; prefer question + concepts, trim answer_so_far."""
    topics = list(getattr(request, "previous_topics", None) or [])
    if not topics:
        return "(none)"
    lines: list[str] = []
    for topic in topics[:_PREVIOUS_TOPICS_CAP]:
        idx = int(getattr(topic, "question_index", 0) or 0)
        text = str(getattr(topic, "question_text", "") or "").strip()
        concepts = [
            str(c).strip()
            for c in (getattr(topic, "expected_concepts", None) or [])
            if str(c).strip()
        ]
        answer = str(getattr(topic, "answer_so_far", "") or "").strip()
        if len(answer) > _ANSWER_SO_FAR_CAP:
            answer = answer[-_ANSWER_SO_FAR_CAP:].lstrip() + "…"
        concept_s = ", ".join(concepts[:8]) if concepts else "(none)"
        line = f"Q{idx}: {text or '(no text)'} | concepts: {concept_s}"
        if answer:
            line += f" | said: {answer}"
        lines.append(line)
    return "\n".join(lines) if lines else "(none)"


def parse_overlap_hits(
    raw: Any,
    *,
    allowed_indexes: set[int],
    answer_text: str = "",
) -> list[OverlapHitModel]:
    if not raw or not allowed_indexes:
        return []
    if not isinstance(raw, list):
        raw = [raw]
    out: list[OverlapHitModel] = []
    seen: set[int] = set()
    for item in raw:
        try:
            hit = OverlapHitModel.model_validate(item)
        except (ValidationError, TypeError, ValueError):
            continue
        if hit.question_index not in allowed_indexes or hit.question_index in seen:
            continue
        if hit.confidence < FOLLOW_UP_CONFIDENCE_DIRECT or not hit.is_explicit:
            continue
        evidence = hit.evidence or hit.excerpt
        if answer_text and not evidence_in_answer(evidence, answer_text):
            continue
        seen.add(hit.question_index)
        out.append(hit)
    return out


def parse_topic_candidate(raw: Any) -> TopicCandidateModel | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        return None
    try:
        cand = TopicCandidateModel.model_validate(raw)
    except (ValidationError, TypeError, ValueError):
        return None
    if not cand.topic:
        return None
    return cand


def candidate_from_tool_args(args: Any) -> TopicCandidateModel | None:
    if not isinstance(args, dict):
        return parse_topic_candidate(args)
    nested = args.get("follow_up")
    if isinstance(nested, dict):
        parsed = parse_topic_candidate(nested)
        if parsed is not None:
            return parsed
    return parse_topic_candidate(
        {
            "topic": args.get("topic"),
            "confidence": args.get("confidence"),
            "evidence": args.get("evidence"),
            "is_explicit": args.get("is_explicit"),
            "value": args.get("value"),
            "source": args.get("source") or "candidate_answer",
        }
    )


def apply_follow_up_validation(
    action: str,
    candidate: TopicCandidateModel | None,
    answer_text: str,
    *,
    skip_evidence: bool,
) -> tuple[str, TopicCandidateModel | None]:
    """Layer-1 fail-closed. Temporal still re-validates."""
    if action not in ("follow_up", "confirm"):
        return action, None
    if skip_evidence:
        return action, candidate
    if candidate is None or not candidate.topic:
        return "next", None
    if not candidate.is_explicit:
        return "next", None
    if not evidence_in_answer(candidate.evidence, answer_text):
        return "next", None
    if candidate.confidence < FOLLOW_UP_CONFIDENCE_CONFIRM:
        return "next", None
    return action, candidate


def parse_concepts_delta(raw: Any) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        text = str(item or "").strip()
        key = text.casefold()
        if not text or key in seen:
            continue
        seen.add(key)
        out.append(text)
    return out


def attach_overlap_hits(
    response: pb2.RouteNextTurnResponse,
    hits: list[OverlapHitModel],
) -> pb2.RouteNextTurnResponse:
    adder = getattr(response.overlap_hits, "add", None)
    if callable(adder):
        for hit in hits:
            adder(
                question_index=hit.question_index,
                excerpt=hit.excerpt,
                confidence=float(hit.confidence or 0.0),
                evidence=hit.evidence or hit.excerpt,
                is_explicit=bool(hit.is_explicit),
            )
        return response
    # Generated stubs without overlap_hits: keep action/spoken only.
    return response


def attach_follow_up(
    response: pb2.RouteNextTurnResponse,
    candidate: TopicCandidateModel | None,
    concepts_delta: list[str],
) -> pb2.RouteNextTurnResponse:
    if candidate is not None and candidate.topic:
        response.follow_up.CopyFrom(
            pb2.TopicCandidate(
                topic=candidate.topic,
                confidence=float(candidate.confidence or 0.0),
                evidence=candidate.evidence,
                is_explicit=bool(candidate.is_explicit),
                source=candidate.source or "candidate_answer",
                value=candidate.value,
            )
        )
    if concepts_delta:
        response.concepts_covered_delta.extend(concepts_delta)
    return response


def truncate_route_reason(reason: str, *, max_words: int = ROUTE_REASON_MAX_WORDS) -> str:
    """Hard-cap internal tool reason to keep tool-call tokens tiny."""
    words = (reason or "").strip().split()
    if not words:
        return ""
    if len(words) <= max_words:
        return " ".join(words)
    return " ".join(words[:max_words])


def validate_spoken_language(text: str, expected: str) -> bool:
    """Heuristic check that spoken_text is in the expected language."""
    if not text or not text.strip():
        return True

    if expected == "vi":
        vietnamese_chars = set(
            "ăắằẳẵặâấầẩẫậđêếềểễệôốồổỗộơớờởỡợưứừửữựỳỷỹỵ"
            "ĂẮẰẲẴẶÂẤẦẨẪẬĐÊẾỀỂỄỆÔỐỒỔỖỘƠỚỜỞỠỢƯỨỪỬỮỰỲỶỸỴ"
        )
        vietnamese_markers = [
            "của", "và", "là", "có", "được", "cho", "một",
            "trong", "này", "với", "không", "từ", "các",
            "đã", "người", "những", "theo", "về", "tại",
        ]
        if any(ch in vietnamese_chars for ch in text):
            return True
        text_lower = text.lower()
        return any(f" {word} " in f" {text_lower} " for word in vietnamese_markers)

    if expected == "en":
        vietnamese_chars = set(
            "ăắằẳẵặâấầẩẫậđêếềểễệôốồổỗộơớờởỡợưứừửữựỳỷỹỵ"
            "ĂẮẰẲẴẶÂẤẦẨẪẬĐÊẾỀỂỄỆÔỐỒỔỖỘƠỚỜỞỠỢƯỨỪỬỮỰỲỶỸỴ"
        )
        vn_char_count = sum(1 for ch in text if ch in vietnamese_chars)
        total_alpha = sum(1 for ch in text if ch.isalpha())
        if total_alpha == 0:
            return True
        return (vn_char_count / total_alpha) < 0.05

    return True


# Router failure: an answer with at least this many words counts as "substantive"
# enough to move on; below it, the current question is repeated (once).
ROUTER_ERROR_SUBSTANTIVE_MIN_WORDS = {"en": 8, "vi": 12}


def pick_bridge(
    pool: dict[str, Sequence[str]], language: str, session_id: str, turn: int
) -> str:
    """Deterministically pick one phrase from a named pool by session + turn.

    sha256 (not ``hash()``) so the choice is stable across processes/replays.
    """
    lang = language if language in ("en", "vi") else "en"
    options = list(pool.get(lang) or pool.get("en") or ())
    if not options:
        return ""
    digest = hashlib.sha256(f"{session_id or ''}:{int(turn)}".encode("utf-8")).digest()
    return options[int.from_bytes(digest[:4], "big") % len(options)]


def _already_repeated(history: Sequence[Any], language: str, question: str) -> bool:
    """True if the repeat line was already spoken since ``question`` was asked."""
    prefix = ROUTE_REPEAT_QUESTION_TEMPLATE[language].split("{q}")[0].strip().casefold()
    q = " ".join(question.casefold().split())
    for turn in reversed(list(history or ())):
        role = str(getattr(turn, "role", "") or "").strip().lower()
        if role not in ("interviewer", "assistant", "ai"):
            continue
        text = " ".join(str(getattr(turn, "text", "") or "").casefold().split())
        if text.startswith(prefix):
            return True
        if q and q in text:
            return False  # reached the turn that asked the question
    return False


def route_next_turn_fallback(
    language: str,
    reason: str = "fallback",
    *,
    request: Any = None,
) -> pb2.RouteNextTurnResponse:
    """Safe reply when the LLM router fails.

    Never silently drops the candidate's question: with a substantive answer it
    moves on with a neutral (pooled) acknowledge; otherwise it repeats the
    CURRENT question once (``meta`` keeps the FSM on the same question; the
    workflow caps meta turns per question). Without request context (stub
    path) it keeps the legacy neutral ``next``.
    """
    lang = language if language in ("en", "vi") else "en"
    if request is None:
        return pb2.RouteNextTurnResponse(
            action="next",
            spoken_text=ROUTE_FALLBACK_SPOKEN[lang],
            reason=reason[:200],
        )
    history = list(getattr(request, "conversation_history", None) or [])
    answer = str(getattr(request, "answer_text", "") or "").strip()
    question = str(getattr(request, "current_question_text", "") or "").strip()
    substantive = len(answer.split()) >= ROUTER_ERROR_SUBSTANTIVE_MIN_WORDS[lang]
    if not substantive and question and not _already_repeated(history, lang, question):
        return pb2.RouteNextTurnResponse(
            action="meta",
            spoken_text=ROUTE_REPEAT_QUESTION_TEMPLATE[lang].format(q=question),
            reason=f"router_error_repeat:{reason}"[:200],
        )
    bridge = pick_bridge(
        ROUTE_BRIDGE_POOL_NEXT,
        lang,
        str(getattr(request, "session_id", "") or ""),
        len(history),
    )
    return pb2.RouteNextTurnResponse(
        action="next",
        spoken_text=bridge or ROUTE_FALLBACK_SPOKEN[lang],
        reason=reason[:200],
    )
