"""LLMService - LLM-based question generation, answer evaluation, and session summary.

Uses the OpenAI chat completions API (single client, optional model fallback chain) to:
- Generate contextually relevant interview questions based on job description + CV data
- Evaluate candidate answers with structured feedback (score, strengths, weaknesses, improvements)
- Generate session summaries with overall performance ratings

Requirements validated: 4.5, 4.8, 14.1, 14.2, 14.3, 14.4, 2.4, 2.5, 2.6, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 6.1, 6.2, 6.3, 6.4
- Generate contextually relevant question using LLM based on Job_Description and CV data within 10 seconds
- Return structured evaluation (score, feedback, follow-up suggestion) within 15 seconds
- Generate structured feedback including strengths, weaknesses, and improvement suggestions
- Generate overall session summary with performance rating based on all answers
- Generate feedback that references specific parts of the candidate's answer
- Complete feedback generation within 20 seconds
- Generate all interview questions in the selected language (Vietnamese or English)
- Generate all evaluation feedback in the selected language
- Generate the session summary in the selected language
- Use natural conversational language in generated questions
- Probe on brief answers, acknowledge comprehensive answers
- Construct language-aware system prompts for all LLM interactions
"""

from __future__ import annotations

import logging
import os

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from cv_analysis.llm_client import LANE_LIVE, OpenAIChatClient, llm_call_budget
from cv_analysis.llm_client.settings import load_settings
from cv_analysis.llm_provider import LLMClient
from ..evaluation.prompts import (
    ANSWER_EVALUATION_SYSTEM_PROMPT,
    ANSWER_EVALUATION_USER_TEMPLATE,
    SESSION_SUMMARY_SYSTEM_PROMPT,
    SESSION_SUMMARY_USER_TEMPLATE,
)
from ..question_gen import (
    BRIEF_ANSWER_THRESHOLD,
    COMPREHENSIVE_ANSWER_THRESHOLD,
    CONVERSATIONAL_STYLE_INSTRUCTION,
    GREETING_FALLBACK,
    LANGUAGE_SYSTEM_INSTRUCTIONS,
    QUESTION_GENERATION_SYSTEM_PROMPT,
)
from ..turn_routing.service import (
    ROUTE_FALLBACK_SPOKEN,
    ROUTE_NEXT_TURN_SYSTEM_PROMPT,
    ROUTE_NEXT_TURN_TOOLS,
    ROUTE_NEXT_TURN_USER_TEMPLATE,
    ROUTE_REASON_MAX_WORDS,
    ROUTE_REDIRECT_BARRIER_SPOKEN,
    ROUTE_TOOL_TO_ACTION,
    SCRIPTED_READING_NUDGE_DIRECTIVE,
    RouteNextTurnResult,
    execute_route_next_turn,
    route_next_turn_fallback,
    truncate_route_reason,
    validate_spoken_language,
)
from .answer_evaluation import AnswerEvaluationMixin
from .errors import LLMServiceError
from .question_generation import DUPLICATE_REGEN_MIN_SECONDS, QuestionGenerationMixin

# Re-export routing symbols for existing test/import paths.
__all__ = [
    "LLMService",
    "LLMServiceError",
    "RouteNextTurnResult",
    "ANSWER_EVALUATION_SYSTEM_PROMPT",
    "ANSWER_EVALUATION_USER_TEMPLATE",
    "BRIEF_ANSWER_THRESHOLD",
    "COMPREHENSIVE_ANSWER_THRESHOLD",
    "CONVERSATIONAL_STYLE_INSTRUCTION",
    "GREETING_FALLBACK",
    "LANGUAGE_SYSTEM_INSTRUCTIONS",
    "QUESTION_GENERATION_SYSTEM_PROMPT",
    "DUPLICATE_REGEN_MIN_SECONDS",
    "SESSION_SUMMARY_SYSTEM_PROMPT",
    "SESSION_SUMMARY_USER_TEMPLATE",
    "ROUTE_FALLBACK_SPOKEN",
    "ROUTE_REDIRECT_BARRIER_SPOKEN",
    "ROUTE_NEXT_TURN_TOOLS",
    "ROUTE_NEXT_TURN_SYSTEM_PROMPT",
    "ROUTE_NEXT_TURN_USER_TEMPLATE",
    "ROUTE_REASON_MAX_WORDS",
    "ROUTE_TOOL_TO_ACTION",
    "SCRIPTED_READING_NUDGE_DIRECTIVE",
    "truncate_route_reason",
]

logger = logging.getLogger(__name__)

# Timeout constraints from requirements (increased for CPU-only inference)
QUESTION_GENERATION_TIMEOUT = 120.0  # Increased from 10s for CPU inference
ANSWER_EVALUATION_TIMEOUT = 120.0  # Increased from 15s for CPU inference
SESSION_SUMMARY_TIMEOUT = 180.0  # Increased from 20s for CPU inference

# Live interview turns (greeting / question / RouteNextTurn) run while the
# candidate waits in silence. One overall budget covers the whole model
# fallback chain + OpenAI fallback + duplicate-question regen; on expiry the
# caller's deterministic fallback takes over. Summary/eval keep the long
# client timeout (they run in background workflow activities).
DEFAULT_INTERVIEW_LLM_TIMEOUT = 12.0


def _env_seconds(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        logger.warning("Invalid %s=%r; using %.0fs", name, raw, default)
        return default
    return value if value > 0 else default


class LLMService(QuestionGenerationMixin, AnswerEvaluationMixin):
    """Interview generation service (OpenAI chat completions).

    Question/greeting generation and answer/session scoring live in the
    mixins; this class owns provider selection, budgets and turn routing.
    """

    def __init__(
        self,
        llm_client: LLMClient | None = None,
    ) -> None:
        # Per-request client timeout is the long (summary/eval) bound; live
        # calls are additionally capped by ``self._live_timeout`` via
        # llm_call_budget so a slow provider can never stall a live turn.
        self._live_timeout = _env_seconds(
            "INTERVIEW_LLM_TIMEOUT", DEFAULT_INTERVIEW_LLM_TIMEOUT
        )
        timeout = max(
            self._live_timeout,
            _env_seconds("INTERVIEW_LLM_LONG_TIMEOUT", SESSION_SUMMARY_TIMEOUT),
        )

        if llm_client is not None:
            self._llm_client = llm_client
            return
        settings = load_settings()
        # Live interview always talks to OpenAI (LLM_PROVIDER does not apply).
        self._llm_client = OpenAIChatClient(
            model=settings.interview_model,
            base_url=settings.base_url,
            timeout=timeout,
            fallback_models=list(settings.interview_fallback_models),
            use_json_response_format=True,
            fast_model=settings.fast_model,
        )
        logger.info(
            "LLMService initialized: provider=openai model=%s base_url=%s "
            "timeout=%.0fs live_timeout=%.0fs fallback_count=%d",
            settings.interview_model,
            settings.base_url,
            timeout,
            self._live_timeout,
            len(settings.interview_fallback_models),
        )

    @property
    def live_timeout(self) -> float:
        """Overall budget (seconds) for one live interview LLM turn."""
        return getattr(self, "_live_timeout", DEFAULT_INTERVIEW_LLM_TIMEOUT)

    def _live_budget(self):
        """Live lane + INTERVIEW_LLM_TIMEOUT; nests inside any gRPC-deadline budget."""
        return llm_call_budget(self.live_timeout, lane=LANE_LIVE)

    def _validate_language(self, text: str, expected: str) -> bool:
        """Heuristic check that the output text is in the expected language."""
        return validate_spoken_language(text, expected)

    def route_next_turn(
        self,
        request: pb2.RouteNextTurnRequest,
        *,
        consecutive_redirects: int = 0,
        scripted_reading_nudge: bool = False,
    ) -> pb2.RouteNextTurnResponse:
        """Decide encourage | clarify | redirect | confirm | follow_up | next via forced tool-calling.

        On any parse/validation failure returns a safe fallback: action=next
        with a language-correct spoken bridge.
        """
        with self._live_budget():
            return execute_route_next_turn(
                self._llm_client,
                request,
                consecutive_redirects=consecutive_redirects,
                scripted_reading_nudge=scripted_reading_nudge,
                validate_language=self._validate_language,
            )

    @staticmethod
    def _route_next_turn_fallback(
        language: str,
        reason: str = "fallback",
    ) -> pb2.RouteNextTurnResponse:
        return route_next_turn_fallback(language, reason=reason)

    def shutdown(self) -> None:
        """Close the owned LLM HTTP client when supported."""
        close = getattr(self._llm_client, "close", None)
        if callable(close):
            close()
        logger.info("LLMService shut down")

