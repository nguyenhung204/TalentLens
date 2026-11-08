"""Application service that executes one live interview routing decision."""

from __future__ import annotations

import logging
import time
from typing import Any, Callable

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from cv_analysis.llm_client import LLMClientError
from cv_analysis.llm_client.prompt_safety import untrusted_block
from pydantic import ValidationError

from ..canary import context_budget_enabled_for_session
from ..context_budget import (
    build_keyword_context,
    estimate_prompt_tokens,
    format_history_block,
    keywords_from_cv_json,
    merge_compressed_summary,
    prepare_spoken_turn,
    trim_recent_turns,
    turn_count_bucket,
)
from ..question_gen import LANGUAGE_SYSTEM_INSTRUCTIONS
from .contracts import RouteNextTurnResult, TopicCandidateModel
from .fast_path import (
    effective_max_follow_up_depth,
    fast_path_route,
    named_terms_hint,
    near_empty_answer,
    tools_for_answer,
)
from .prompts import ROUTE_BRIDGE_POOL_NEXT
from .response_policy import (
    apply_follow_up_validation,
    attach_follow_up,
    attach_overlap_hits,
    candidate_from_tool_args,
    compose_meta_spoken,
    format_previous_topics_block,
    meta_spoken_leaks_concepts,
    parse_concepts_delta,
    parse_overlap_hits,
    parse_topic_candidate,
    pick_bridge,
    route_next_turn_fallback,
    truncate_route_reason,
    validate_spoken_language,
)
from .tool_schema import (
    META_SUBTYPES,
    ROUTE_FALLBACK_SPOKEN,
    ROUTE_NEXT_TURN_SYSTEM_PROMPT,
    ROUTE_NEXT_TURN_TOOLS,
    ROUTE_NEXT_TURN_USER_TEMPLATE,
    ROUTE_REASON_MAX_WORDS,
    ROUTE_REDIRECT_BARRIER_SPOKEN,
    ROUTE_TOOL_TO_ACTION,
    SCRIPTED_READING_NUDGE_DIRECTIVE,
)

logger = logging.getLogger(__name__)

# Stable facade while callers migrate from ``interview.routing``.
__all__ = [
    "META_SUBTYPES",
    "ROUTE_FALLBACK_SPOKEN",
    "ROUTE_NEXT_TURN_SYSTEM_PROMPT",
    "ROUTE_NEXT_TURN_TOOLS",
    "ROUTE_NEXT_TURN_USER_TEMPLATE",
    "ROUTE_REASON_MAX_WORDS",
    "ROUTE_REDIRECT_BARRIER_SPOKEN",
    "ROUTE_TOOL_TO_ACTION",
    "SCRIPTED_READING_NUDGE_DIRECTIVE",
    "RouteNextTurnResult",
    "TopicCandidateModel",
    "compose_meta_spoken",
    "execute_route_next_turn",
    "format_previous_topics_block",
    "meta_spoken_leaks_concepts",
    "parse_overlap_hits",
    "route_next_turn_fallback",
    "truncate_route_reason",
    "validate_spoken_language",
]


def execute_route_next_turn(
    llm_client: Any,
    request: pb2.RouteNextTurnRequest,
    *,
    consecutive_redirects: int = 0,
    scripted_reading_nudge: bool = False,
    validate_language: Callable[[str, str], bool] | None = None,
) -> pb2.RouteNextTurnResponse:
    """Decide encourage | clarify | redirect | confirm | follow_up | next via forced tool-calling.

    On any parse/validation failure returns a safe fallback: action=next
    with a language-correct spoken bridge.
    """
    start_time = time.monotonic()
    lang_check = validate_language or validate_spoken_language
    lang = (
        request.language_preference
        if request.language_preference in ("en", "vi")
        else "en"
    )
    redirect_hint = consecutive_redirects
    if hasattr(request, "consecutive_redirect_count"):
        try:
            proto_count = int(getattr(request, "consecutive_redirect_count") or 0)
        except (TypeError, ValueError):
            proto_count = 0
        # Protobuf defaults unset ints to 0; take the stronger signal from kwarg or proto.
        redirect_hint = max(redirect_hint, proto_count)

    if redirect_hint >= 1:
        return pb2.RouteNextTurnResponse(
            action="next",
            spoken_text=ROUTE_REDIRECT_BARRIER_SPOKEN[lang],
            reason="consecutive_redirect_cap",
        )

    fast = fast_path_route(request, lang)
    if fast is not None:
        logger.info(
            "RouteNextTurn fast path: session_id=%s action=%s reason=%s",
            request.session_id, fast.action, fast.reason,
        )
        return fast

    history_lines: list[Any] = []
    for turn in request.conversation_history:
        role = (turn.role or "unknown").strip() or "unknown"
        text = (turn.text or "").strip()
        if text:
            source = (getattr(turn, "source", "") or "").strip()
            confidence = float(getattr(turn, "confidence", 0.0) or 0.0)
            label = "verified candidate" if source == "official_answer" else role
            history_lines.append(
                {
                    "role": label,
                    "text": text,
                    "source": source,
                    "confidence": confidence,
                }
            )

    use_budget = context_budget_enabled_for_session(request.session_id or "")
    compressed = ""
    if hasattr(request, "compressed_history_summary"):
        compressed = (getattr(request, "compressed_history_summary", None) or "").strip()

    if use_budget:
        recent = trim_recent_turns(history_lines, n=5)
        if len(history_lines) > 5:
            dropped = history_lines[:-5]
            compressed = merge_compressed_summary(compressed, dropped)
        history_block = format_history_block(
            recent, compressed_summary=compressed, n=5
        )
        jd_kw = build_keyword_context(
            jd_text=(request.job_description_text or "").strip()
        )
        cv_raw = (request.cv_summary or "").strip()
        if cv_raw.startswith("{") or cv_raw.startswith("["):
            cv_kw = keywords_from_cv_json(cv_raw)
        else:
            cv_kw = (
                build_keyword_context(jd_text=cv_raw) if cv_raw else "(not specified)"
            )
        logger.info(
            "context_budget.route_next_turn session_id=%s bucket=%s tokens≈%d",
            request.session_id,
            turn_count_bucket(len(history_lines)),
            estimate_prompt_tokens(history_block, jd_kw, cv_kw),
        )
    else:
        history_block = (
            "\n".join(f"{t['role']}: {t['text']}" for t in history_lines[-12:])
            or "(none)"
        )
        jd_kw = (request.job_description_text or "").strip()[:1200] or "(not specified)"
        cv_kw = (request.cv_summary or "").strip()[:800] or "(not specified)"

    answer_text = (request.answer_text or "").strip()
    conversational_context = (
        getattr(request, "conversational_context", "") or ""
    ).strip()
    context_source = (getattr(request, "context_source", "") or "").strip()
    try:
        context_confidence = float(
            getattr(request, "context_confidence", 0.0) or 0.0
        )
    except (TypeError, ValueError):
        context_confidence = 0.0
    if len(answer_text) > 1500:
        answer_text = answer_text[:1500] + "…"

    concepts = [
        str(c).strip()
        for c in (getattr(request, "expected_concepts", None) or [])
        if str(c).strip()
    ]
    expected_concepts_str = ", ".join(concepts[:8]) if concepts else "(none)"
    previous_topics_block = format_previous_topics_block(request)
    pending_confirm_topic = str(
        getattr(request, "pending_confirm_topic", "") or ""
    ).strip()
    explored = [
        str(t).strip()
        for t in (getattr(request, "explored_topics", None) or [])
        if str(t).strip()
    ]
    covered = [
        str(c).strip()
        for c in (getattr(request, "concepts_covered", None) or [])
        if str(c).strip()
    ]
    allowed_overlap = {
        int(getattr(topic, "question_index", 0) or 0)
        for topic in (getattr(request, "previous_topics", None) or [])
        if int(getattr(topic, "question_index", 0) or 0) > 0
    }

    lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
        lang, LANGUAGE_SYSTEM_INSTRUCTIONS["en"]
    )
    system_prompt = f"{lang_instruction}\n\n{ROUTE_NEXT_TURN_SYSTEM_PROMPT}"
    if scripted_reading_nudge:
        system_prompt = f"{system_prompt}\n{SCRIPTED_READING_NUDGE_DIRECTIVE}"
    user_prompt = ROUTE_NEXT_TURN_USER_TEMPLATE.format(
        language=lang,
        current_question=untrusted_block(
            "CURRENT_QUESTION", (request.current_question_text or "").strip() or "(none)"
        ),
        answer_text=untrusted_block("CANDIDATE_ANSWER", answer_text or "(silent)"),
        conversational_context=untrusted_block(
            "CONVERSATIONAL_CONTEXT", conversational_context or "(none)"
        ),
        context_source=context_source or "(none)",
        context_confidence=f"{max(0.0, min(context_confidence, 1.0)):.2f}",
        encourage_count=int(request.encourage_count or 0),
        clarify_count=int(request.clarify_count or 0),
        consecutive_redirects=redirect_hint,
        follow_up_depth=int(getattr(request, "follow_up_depth", 0) or 0),
        max_follow_up_depth=effective_max_follow_up_depth(request),
        explored_topics=", ".join(explored) if explored else "(none)",
        concepts_covered=", ".join(covered) if covered else "(none)",
        pending_confirm_topic=pending_confirm_topic or "(none)",
        expected_concepts=expected_concepts_str,
        named_terms=named_terms_hint(
            answer_text, request.current_question_text or "", concepts
        ),
        previous_topics=previous_topics_block,
        history=untrusted_block("HISTORY", history_block),
        job_description=untrusted_block("JOB_KEYWORDS", jd_kw),
        cv_summary=untrusted_block("CV_KEYWORDS", cv_kw),
    )

    try:
        generate_tool_call = getattr(llm_client, "generate_tool_call", None)
        if callable(generate_tool_call):
            tool_result = generate_tool_call(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                tools=tools_for_answer(near_empty_answer(answer_text), request),
                temperature=0.0,
                max_tokens=320,
                tool_choice="required",
            )
            tool_name = str(tool_result.get("name") or "").strip()
            action = ROUTE_TOOL_TO_ACTION.get(tool_name)
            if not action:
                raise ValueError(f"unknown tool: {tool_name}")
            args = tool_result.get("arguments") or {}
            parsed = {
                "action": action,
                "spoken_text": args.get("spoken_text", ""),
                "meta_subtype": args.get("meta_subtype", ""),
                "reason": truncate_route_reason(
                    str(args.get("reason", "") or f"tool:{tool_name}")
                ),
                "overlap_hits": parse_overlap_hits(
                    args.get("overlap_hits"),
                    allowed_indexes=allowed_overlap,
                    answer_text=answer_text,
                ),
                "follow_up": candidate_from_tool_args(args),
                "concepts_covered_delta": parse_concepts_delta(
                    args.get("concepts_covered_delta")
                ),
                "relevance": args.get("relevance", 0.0),
                "missing_concepts": parse_concepts_delta(
                    args.get("missing_concepts")
                ),
            }
        else:
            parsed = llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.0,
                max_tokens=220,
            )
            if isinstance(parsed, dict):
                parsed = {
                    **parsed,
                    "reason": truncate_route_reason(str(parsed.get("reason") or "")),
                    "overlap_hits": parse_overlap_hits(
                        parsed.get("overlap_hits"),
                        allowed_indexes=allowed_overlap,
                        answer_text=answer_text,
                    ),
                    "follow_up": candidate_from_tool_args(parsed),
                    "concepts_covered_delta": parse_concepts_delta(
                        parsed.get("concepts_covered_delta")
                    ),
                    "relevance": parsed.get("relevance", 0.0),
                    "missing_concepts": parse_concepts_delta(
                        parsed.get("missing_concepts")
                    ),
                }
        original_action = str(parsed.get("action") or "")
        raw_follow = parsed.get("follow_up")
        if not isinstance(raw_follow, TopicCandidateModel):
            raw_follow = parse_topic_candidate(raw_follow)
        action, candidate = apply_follow_up_validation(
            original_action,
            raw_follow,
            answer_text,
            skip_evidence=bool(pending_confirm_topic),
        )
        if action != original_action:
            logger.info(
                "RouteNextTurn %s downgraded to %s: session_id=%s topic=%r evidence=%r "
                "explicit=%s confidence=%s",
                original_action, action, request.session_id,
                getattr(raw_follow, "topic", None), getattr(raw_follow, "evidence", None),
                getattr(raw_follow, "is_explicit", None), getattr(raw_follow, "confidence", None),
            )
        parsed["action"] = action
        parsed["follow_up"] = candidate
        if action == "next" and original_action in ("follow_up", "confirm"):
            parsed["spoken_text"] = pick_bridge(
                ROUTE_BRIDGE_POOL_NEXT,
                lang,
                request.session_id or "",
                len(request.conversation_history),
            ) or ROUTE_FALLBACK_SPOKEN[lang]
        if action == "meta":
            # Compose a safe interaction reply: short ack/decline + re-anchor to the
            # current question. Never let the model's text carry answer content.
            meta_subtype = str(parsed.get("meta_subtype") or "").strip().lower()
            if meta_subtype not in META_SUBTYPES:
                meta_subtype = "decline_help"  # safest default when uncertain
            parsed["spoken_text"] = compose_meta_spoken(
                subtype=meta_subtype,
                llm_spoken=str(parsed.get("spoken_text") or ""),
                current_question=(request.current_question_text or "").strip(),
                language=lang,
                concepts=concepts,
            )
        validated = RouteNextTurnResult.model_validate(parsed)
        current_q = (request.current_question_text or "").strip()
        # A partial can only be echoed as a cautious acknowledgement. It never
        # enters evidence extraction/coverage, but allowing its terms here keeps
        # the spoken repair from losing a recognised technology name.
        allowlist = [
            current_q,
            jd_kw,
            cv_kw,
            pending_confirm_topic,
            conversational_context,
        ]
        if candidate is not None:
            allowlist.append(candidate.topic)
            allowlist.append(candidate.evidence)
        # Confirm/follow-up utterances are already evidence-gated; don't let the
        # TitleCase scrub turn "nhắc đến Cilium" into a generic probe. Meta replies
        # are safe-composed (ack + verbatim current question) — keep them intact.
        if validated.action in ("confirm", "follow_up", "meta"):
            allowlist.append(validated.spoken_text)
        spoken = prepare_spoken_turn(
            validated.spoken_text,
            allowlist_sources=allowlist,
            language=lang,
            max_words=48,
            answer_text=answer_text,
        )
        if not lang_check(spoken, lang):
            logger.warning(
                "RouteNextTurn spoken_text language mismatch; keeping text "
                "(session_id=%s lang=%s)",
                request.session_id,
                lang,
            )
        elapsed_ms = int((time.monotonic() - start_time) * 1000)
        logger.info(
            "RouteNextTurn ok: session_id=%s action=%s language=%s time_ms=%d "
            "reason=%s overlap=%d",
            request.session_id,
            validated.action,
            lang,
            elapsed_ms,
            (validated.reason or "")[:120],
            len(validated.overlap_hits),
        )
        response = pb2.RouteNextTurnResponse(
            action=validated.action,
            spoken_text=spoken,
            reason=validated.reason or "",
            relevance=validated.relevance,
            missing_concepts=validated.missing_concepts,
        )
        attach_follow_up(response, candidate, validated.concepts_covered_delta)
        return attach_overlap_hits(response, validated.overlap_hits)
    except (ValidationError, LLMClientError, TypeError, ValueError, KeyError) as exc:
        logger.warning(
            "RouteNextTurn fallback to next: session_id=%s error=%s",
            request.session_id,
            exc,
        )
        return route_next_turn_fallback(lang, reason=f"fallback:{exc}", request=request)
    except Exception as exc:  # noqa: BLE001 — never crash the live session
        logger.exception(
            "RouteNextTurn unexpected error; fallback next: session_id=%s",
            request.session_id,
        )
        return route_next_turn_fallback(
            lang, reason=f"unexpected:{exc}", request=request
        )
