"""Answer / session scoring for LLMService (eval lane, caller-deadline budget)."""

from __future__ import annotations

import logging
import time
from typing import Any

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from cv_analysis.groq_client import GroqLLMClientError

from ..evaluation.critic import run_evaluation_loop, run_summary_loop
from ..evaluation.prompts import (
    build_answer_evaluation_user_prompt,
    build_evaluation_system_prompt,
    build_session_summary_user_prompt,
    build_summary_system_prompt,
    ensure_non_empty_list,
    normalize_expected_answer_fit,
    parse_semantic_match,
)
from ..evaluation.models import rating_for_score, round_score
from ..evaluation.quote_alignment import load_sentence_chapters
from ..evaluation.session import evaluate_session as run_evaluate_session
from .errors import LLMServiceError

logger = logging.getLogger(__name__)


def formula_overall(questions_and_answers: Any) -> tuple[float, str]:
    """Mean of per-question scores (each clamped to 0-10) and its rating band.

    Questions carry no weight today, so every question counts once. The
    workflow sends every asked main question (unanswered ones as 0), so the
    denominator matches the holistic pass. With no scored question the
    session is 0 / "poor": a model-invented number is never kept. Scores are
    rounded to one decimal (numeric(3,1), shown toFixed(1)) before the band
    is picked so the label always matches the displayed value.
    """
    scores = [
        round_score(max(0.0, min(10.0, float(qa.score))))
        for qa in (questions_and_answers or [])
        if qa.score == qa.score  # drop NaN
    ]
    overall = round_score(sum(scores) / len(scores)) if scores else 0.0
    return overall, rating_for_score(overall)


class AnswerEvaluationMixin:
    """Requires ``self._llm_client`` (LLMService)."""

    def evaluate_answer(
        self,
        request: pb2.EvaluationRequest,
        language_preference: str = "en",
    ) -> pb2.EvaluationResponse:
        """Evaluate a candidate's answer with structured feedback.

        Args:
            request: EvaluationRequest with question, answer, and context.
            language_preference: Language for the generated evaluation ("en" or "vi").

        Returns:
            EvaluationResponse with score (0-10), strengths, weaknesses,
            improvement suggestions, and follow-up suggestion.

        Raises:
            LLMServiceError: If evaluation fails.
        """
        start_time = time.monotonic()

        user_prompt = build_answer_evaluation_user_prompt(
            question_text=request.question_text,
            answer_text=request.answer_text,
            job_description_text=request.job_description_text,
            competencies=list(request.competencies),
        )

        # Build language-aware system prompt for evaluation
        system_prompt = self._build_evaluation_system_prompt(language_preference)

        try:
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.0,
                max_tokens=4096,
            )

            model = run_evaluation_loop(
                draft=parsed if isinstance(parsed, dict) else {},
                generate_json=self._llm_client.generate_json,
                critic_user_prompt=user_prompt,
                revise_user_prompt=user_prompt,
                answer_text=request.answer_text or "",
            )

            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.info(
                f"Answer evaluated: session_id={request.session_id}, "
                f"question_id={request.question_id}, "
                f"score={model.score}, "
                f"language={language_preference}, time_ms={elapsed_ms}, "
                f"needs_human_review={model.needs_human_review}"
            )

            strengths = self._ensure_non_empty_list(
                model.strengths,
                fallback="Attempted to answer the question",
            )
            weaknesses = self._ensure_non_empty_list(
                model.weaknesses,
                fallback="Answer could be more detailed",
            )
            improvements = self._ensure_non_empty_list(
                model.improvement_suggestions,
                fallback="Provide more specific examples",
            )
            follow_up = model.follow_up_suggestion or ""
            answer_summary = model.answer_summary or ""
            if model.needs_human_review:
                # Flag only — do not echo critic_notes (may still leak answer fragments).
                answer_summary = f"{answer_summary}\n[needs_human_review]".strip()

            semantic_match = self._parse_semantic_match(
                model.semantic_match.model_dump()
            )

            return pb2.EvaluationResponse(
                score=model.score,
                strengths=strengths,
                weaknesses=weaknesses,
                improvement_suggestions=improvements,
                follow_up_suggestion=follow_up,
                answer_summary=answer_summary,
                expected_answer_fit=model.expected_answer_fit,
                semantic_match=semantic_match,
            )

        except GroqLLMClientError as e:
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            raise LLMServiceError(
                f"Answer evaluation failed after {elapsed_ms}ms: {e}",
                operation="evaluate_answer",
                session_id=request.session_id,
            ) from e
        except Exception as e:
            # Pydantic validation etc. — fall through legacy path only if draft existed
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            raise LLMServiceError(
                f"Answer evaluation failed after {elapsed_ms}ms: {e}",
                operation="evaluate_answer",
                session_id=request.session_id,
            ) from e

    def evaluate_session(
        self,
        request: pb2.SessionEvaluationRequest,
        language_preference: str = "en",
    ) -> pb2.SessionEvaluationResponse:
        """Holistic pass over the full transcript (formula-scored, quote-verified)."""
        chapters = load_sentence_chapters(request.session_id or "")
        return run_evaluate_session(
            self._llm_client,
            request,
            chapters=chapters,
            language_preference=language_preference,
        )

    def generate_session_summary(
        self,
        request: pb2.SessionSummaryRequest,
        language_preference: str = "en",
    ) -> pb2.SessionSummaryResponse:
        """Generate a comprehensive session summary with overall performance rating.

        Args:
            request: SessionSummaryRequest with all questions and answers from the session.
            language_preference: Language for the generated summary ("en" or "vi").

        Returns:
            SessionSummaryResponse with overall score, rating, summary text,
            strengths, areas for improvement, and recommendations.

        Raises:
            LLMServiceError: If summary generation fails.
        """
        start_time = time.monotonic()

        computed_overall, computed_rating = formula_overall(
            request.questions_and_answers
        )
        user_prompt = build_session_summary_user_prompt(
            request.questions_and_answers,
            overall_score=computed_overall if request.questions_and_answers else None,
            performance_rating=computed_rating,
        )

        # Build language-aware system prompt for summary
        system_prompt = self._build_summary_system_prompt(language_preference)

        try:
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.0,
                max_tokens=4096,
            )

            model = run_summary_loop(
                draft=parsed if isinstance(parsed, dict) else {},
                generate_json=self._llm_client.generate_json,
                critic_user_prompt=user_prompt,
                revise_user_prompt=user_prompt,
            )

            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.info(
                f"Session summary generated: session_id={request.session_id}, "
                f"num_qa={len(request.questions_and_answers)}, "
                f"language={language_preference}, time_ms={elapsed_ms}, "
                f"needs_human_review={model.needs_human_review}"
            )

            # The overall score is a formula over the per-question scores the
            # workflow already computed, never the model's own number (not
            # even with no scored question); the rating is the shared band.
            overall_score, performance_rating = formula_overall(
                request.questions_and_answers
            )

            summary_text = model.summary_text or (
                "Session completed. Please review individual question scores for details."
            )
            if model.needs_human_review:
                summary_text = f"{summary_text}\n[needs_human_review]".strip()

            strengths = self._ensure_non_empty_list(
                model.strengths,
                fallback="Completed the interview session",
            )
            areas_for_improvement = self._ensure_non_empty_list(
                model.areas_for_improvement,
                fallback="Continue practicing interview techniques",
            )
            recommendations = self._ensure_non_empty_list(
                model.recommendations,
                fallback="Practice with more mock interviews",
            )

            return pb2.SessionSummaryResponse(
                session_id=request.session_id,
                overall_score=overall_score,
                performance_rating=performance_rating,
                summary_text=summary_text,
                strengths=strengths,
                areas_for_improvement=areas_for_improvement,
                recommendations=recommendations,
            )

        except GroqLLMClientError as e:
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            raise LLMServiceError(
                f"Session summary generation failed after {elapsed_ms}ms: {e}",
                operation="generate_session_summary",
                session_id=request.session_id,
            ) from e

    def _build_evaluation_system_prompt(self, language_preference: str) -> str:
        """Build a language-aware system prompt for answer evaluation."""
        return build_evaluation_system_prompt(language_preference)

    def _build_summary_system_prompt(self, language_preference: str) -> str:
        """Build a language-aware system prompt for session summary generation."""
        return build_summary_system_prompt(language_preference)

    @classmethod
    def _normalize_expected_answer_fit(cls, raw: Any) -> str:
        """Normalize LLM fit label to a known enum string (or empty)."""
        return normalize_expected_answer_fit(raw)

    @staticmethod
    def _parse_semantic_match(raw: Any) -> pb2.SemanticMatch:
        """Parse semantic_match object; accept hr_notes or legacy notes key."""
        return parse_semantic_match(raw)

    @staticmethod
    def _ensure_non_empty_list(items: Any, fallback: str) -> list[str]:
        """Ensure a list has at least one non-empty string item."""
        return ensure_non_empty_list(items, fallback)
