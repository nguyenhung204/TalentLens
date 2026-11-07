"""Holistic evaluation of a full interview transcript.

One model pass scores every question from evidence anywhere in the session.
Everything that must be trustworthy is then decided deterministically in
``session_verify``: quote verification, human-review flags, the overall score
(mean of per-question scores) and the rating band. The narrative summary is
regenerated from the computed scores when it contradicts them.
"""

from __future__ import annotations

import logging
from typing import Any, Callable

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from cv_analysis.llm_client import LLMClientError
from cv_analysis.llm_client.parsing import PARSE_ERROR_PREFIX
from cv_analysis.llm_client.prompt_safety import UNTRUSTED_DATA_NOTICE

from ..application.errors import LLMServiceError
from .models import SessionSummaryModel
from .quote_alignment import align_quote_to_chapters
from .session_prompts import (
    EVALUATION_LANGUAGE_INSTRUCTIONS,
    TurnView,
    build_session_prompts,
    build_summary_writer_prompts,
    turn_views,
)
from .session_verify import (
    REVIEW_FLAG,
    VerifiedQuestion,
    VerifiedSession,
    summary_contradicts,
    verify_session,
)

logger = logging.getLogger(__name__)

# Deterministic sampling: the same transcript must yield the same scores. The
# shared LLM client exposes no seed parameter (see env-requests R4-H).
EVALUATION_TEMPERATURE = 0.0
# Output budget grows with the session: each per-question item with evidence
# and feedback is ~400-500 tokens; the summary/coverage block ~900.
MAX_TOKENS_BASE = 900
MAX_TOKENS_PER_QUESTION = 500
MAX_TOKENS_CEILING = 8000
MAX_TOKENS_FLOOR = 1500
RETRY_TOKEN_FACTOR = 1.5
SUMMARY_WRITER_MAX_TOKENS = 900

FALLBACK_SUMMARY = {
    "vi": "Điểm tổng {overall:.1f}/10 ({rating}) trên {count} câu hỏi. Vui lòng xem nhận xét từng câu để biết chi tiết.",
    "en": "Overall score {overall:.1f}/10 ({rating}) across {count} questions. See the per-question feedback for details.",
}


def _status_norm(raw: str) -> str:
    value = str(raw or "").strip().lower().replace("-", "_")
    if value in {"covered", "mentioned", "present", "strong"}:
        return "covered"
    if value in {"vague", "partial", "weak", "unclear"}:
        return "vague"
    return "missing"


def max_tokens_for(question_count: int) -> int:
    budget = MAX_TOKENS_BASE + MAX_TOKENS_PER_QUESTION * max(1, question_count)
    return max(MAX_TOKENS_FLOOR, min(MAX_TOKENS_CEILING, budget))


def _is_parse_failure(error: LLMClientError) -> bool:
    return PARSE_ERROR_PREFIX in str(error)


def _usable(parsed: Any) -> bool:
    return isinstance(parsed, dict) and isinstance(parsed.get("per_question"), list)


def _generate_draft(
    generate_json: Callable[..., Any],
    system: str,
    user: str,
    question_count: int,
    session_id: str,
) -> dict[str, Any]:
    """One call, plus one retry with a larger budget for truncated/invalid JSON.

    A second failure raises LLMServiceError: the workflow then falls back to
    per-question evaluation instead of persisting a half-parsed session.
    """
    budget = max_tokens_for(question_count)
    last_error: Exception | None = None
    for attempt in range(2):
        try:
            parsed = generate_json(
                system_prompt=system,
                user_prompt=user,
                temperature=EVALUATION_TEMPERATURE,
                max_tokens=budget,
            )
        except LLMClientError as error:
            if not _is_parse_failure(error):
                raise LLMServiceError(
                    f"Session evaluation failed: {error}",
                    operation="evaluate_session",
                    session_id=session_id,
                ) from error
            last_error = error
        else:
            if _usable(parsed):
                return parsed
            last_error = ValueError("evaluator JSON has no per_question list")
        logger.warning(
            "EvaluateSession draft unusable (attempt %d, max_tokens=%d): %s",
            attempt + 1,
            budget,
            last_error,
        )
        budget = min(MAX_TOKENS_CEILING, int(budget * RETRY_TOKEN_FACTOR))
    raise LLMServiceError(
        f"Session evaluation returned unusable JSON twice: {last_error}",
        operation="evaluate_session",
        session_id=session_id,
    )


def _summary_fields(parsed: dict[str, Any], verified: VerifiedSession) -> dict[str, Any]:
    return {
        "overall_score": verified.overall_score,
        "performance_rating": verified.performance_rating,
        "summary_text": parsed.get("summary_text", ""),
        "strengths": parsed.get("strengths") or [],
        "areas_for_improvement": parsed.get("areas_for_improvement") or [],
        "recommendations": parsed.get("recommendations") or [],
    }


def _consistent_summary(
    generate_json: Callable[..., Any],
    parsed: dict[str, Any],
    verified: VerifiedSession,
    *,
    language: str,
    language_instruction: str,
) -> SessionSummaryModel:
    """Keep the model's narrative only if it agrees with the computed score."""
    summary = SessionSummaryModel.model_validate(_summary_fields(parsed, verified))
    if summary.summary_text and not summary_contradicts(
        summary.summary_text, verified.overall_score, verified.performance_rating
    ):
        return summary

    system, user = build_summary_writer_prompts(
        overall=verified.overall_score,
        rating=verified.performance_rating,
        per_question=[
            (q.view.index, q.view.question_text, q.score, q.draft.answer_summary)
            for q in verified.questions
        ],
        language_instruction=language_instruction,
        untrusted_notice=UNTRUSTED_DATA_NOTICE,
    )
    try:
        rewritten = generate_json(
            system_prompt=system,
            user_prompt=user,
            temperature=EVALUATION_TEMPERATURE,
            max_tokens=SUMMARY_WRITER_MAX_TOKENS,
        )
    except LLMClientError as error:
        logger.warning("Summary rewrite failed; using template summary: %s", error)
        rewritten = {}
    if isinstance(rewritten, dict):
        candidate = SessionSummaryModel.model_validate(
            {**_summary_fields(parsed, verified), **{k: v for k, v in rewritten.items() if v}}
            | {"overall_score": verified.overall_score, "performance_rating": verified.performance_rating}
        )
        if candidate.summary_text and not summary_contradicts(
            candidate.summary_text, verified.overall_score, verified.performance_rating
        ):
            return candidate
    template = FALLBACK_SUMMARY.get(language, FALLBACK_SUMMARY["en"])
    summary.summary_text = template.format(
        overall=verified.overall_score,
        rating=verified.performance_rating,
        count=len(verified.questions),
    )
    return summary


def _per_question_pb(q: VerifiedQuestion) -> pb2.PerQuestionEval:
    draft = q.draft
    notes = [draft.semantic_match.hr_notes.strip()] if draft.semantic_match.hr_notes.strip() else []
    notes.extend(q.detail_lines)
    notes.extend(q.notes)
    notes.extend(q.review_reasons)
    answer_summary = draft.answer_summary.strip()
    if q.needs_review:
        # The report UI flags a question by this marker (lib/report-model.ts).
        answer_summary = f"{answer_summary}\n{REVIEW_FLAG}".strip()
    return pb2.PerQuestionEval(
        question_index=q.view.index,
        question_id=q.view.question_id,
        score=q.score,
        answer_summary=answer_summary,
        expected_answer_fit=draft.expected_answer_fit,
        semantic_match=pb2.SemanticMatch(
            matched_concepts=list(draft.semantic_match.matched_concepts),
            missing_concepts=list(draft.semantic_match.missing_concepts),
            hr_notes="\n".join(dict.fromkeys(notes)),
        ),
        strengths=list(draft.strengths),
        weaknesses=list(draft.weaknesses),
        improvement_suggestions=list(draft.improvement_suggestions),
    )


def resolve_language(request: Any, metadata_language: str) -> str:
    """Request field first (both callers set it), then gRPC metadata."""
    for candidate in (getattr(request, "language_preference", ""), metadata_language):
        value = str(candidate or "").strip().lower()
        if value in EVALUATION_LANGUAGE_INSTRUCTIONS:
            return value
    return "en"


def evaluate_session(
    llm_client: Any,
    request: pb2.SessionEvaluationRequest,
    *,
    chapters: list[dict[str, Any]] | None = None,
    language_preference: str = "en",
) -> pb2.SessionEvaluationResponse:
    lang = resolve_language(request, language_preference)
    views: list[TurnView] = turn_views(list(request.turns or []))
    language_instruction = EVALUATION_LANGUAGE_INSTRUCTIONS[lang]
    system, user = build_session_prompts(
        views,
        job_description=request.job_description_text or "",
        language=lang,
        language_instruction=language_instruction,
        untrusted_notice=UNTRUSTED_DATA_NOTICE,
    )
    parsed = _generate_draft(
        llm_client.generate_json, system, user, len(views), request.session_id or ""
    )
    verified = verify_session(parsed, views, language=lang, status_norm=_status_norm)
    summary = _consistent_summary(
        llm_client.generate_json,
        parsed,
        verified,
        language=lang,
        language_instruction=language_instruction,
    )
    summary_text = summary.summary_text
    if verified.any_review:
        summary_text = f"{summary_text}\n{REVIEW_FLAG}".strip()

    chapter_list = chapters or []
    coverage_out: list[pb2.CoverageItem] = []
    for item in verified.coverage:
        start_ms, end_ms = align_quote_to_chapters(item["quote"], chapter_list)
        coverage_out.append(
            pb2.CoverageItem(
                concept=item["concept"],
                status=item["status"],
                quote=item["quote"],
                source_question_index=item["source_question_index"],
                assigned_question_index=item["assigned_question_index"],
                start_ms=int(start_ms or 0),
                end_ms=int(end_ms or 0),
            )
        )

    logger.info(
        "Session evaluated: session_id=%s questions=%d overall=%.2f rating=%s review=%d",
        request.session_id,
        len(verified.questions),
        verified.overall_score,
        verified.performance_rating,
        sum(1 for q in verified.questions if q.needs_review),
    )
    return pb2.SessionEvaluationResponse(
        overall_score=verified.overall_score,
        performance_rating=verified.performance_rating,
        summary_text=summary_text,
        strengths=summary.strengths,
        areas_for_improvement=summary.areas_for_improvement,
        recommendations=summary.recommendations,
        coverage=coverage_out,
        per_question=[_per_question_pb(q) for q in verified.questions],
    )
