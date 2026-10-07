"""LLMService - LLM-based question generation, answer evaluation, and session summary.

Uses the Groq Cloud API with a free-tier model fallback chain to:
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
import time
import uuid
from typing import Any

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from cv_analysis.groq_client import (
    LANE_LIVE,
    GroqLLMClient,
    GroqLLMClientError,
    llm_call_budget,
    remaining_llm_budget,
)
from cv_analysis.llm_provider import LLMClient
from ..canary import context_budget_enabled_for_session
from ..context_budget import (
    build_covered_topics_hint,
    build_keyword_context,
    duplicate_question_guard_enabled,
    enforce_single_question,
    estimate_prompt_tokens,
    is_duplicate_question,
    merge_compressed_summary,
    record_main_question,
    scrub_ungrounded_proper_nouns,
    trim_recent_turns,
    turn_count_bucket,
)
from ..evaluation.critic import run_evaluation_loop, run_summary_loop
from ..evaluation.prompts import (
    ANSWER_EVALUATION_SYSTEM_PROMPT,
    ANSWER_EVALUATION_USER_TEMPLATE,
    SESSION_SUMMARY_SYSTEM_PROMPT,
    SESSION_SUMMARY_USER_TEMPLATE,
    build_evaluation_system_prompt,
    build_summary_system_prompt,
    ensure_non_empty_list,
    normalize_expected_answer_fit,
    parse_semantic_match,
)
from ..flow_manager import ConversationEntry, InterviewFlowManager
from ..question_gen import (
    BRIEF_ANSWER_THRESHOLD,
    COMPREHENSIVE_ANSWER_THRESHOLD,
    CONVERSATIONAL_STYLE_INSTRUCTION,
    GREETING_FALLBACK,
    GREETING_SYSTEM_PROMPT,
    GREETING_USER_TEMPLATE,
    LANGUAGE_SYSTEM_INSTRUCTIONS,
    QUESTION_GENERATION_SYSTEM_PROMPT,
    QUESTION_GENERATION_USER_TEMPLATE,
)
from ..evaluation.quote_alignment import load_sentence_chapters
from ..evaluation.session import evaluate_session as run_evaluate_session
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

# Re-export routing symbols for existing test/import paths.
__all__ = [
    "LLMService",
    "LLMServiceError",
    "RouteNextTurnResult",
    "ANSWER_EVALUATION_SYSTEM_PROMPT",
    "SESSION_SUMMARY_SYSTEM_PROMPT",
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
# Skip the optional duplicate-question regen when less than this remains.
DUPLICATE_REGEN_MIN_SECONDS = 3.0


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

# Default Groq free-tier model. GroqLLMClient automatically tries its
# FREE_MODELS chain on rate limits or unavailable models.
DEFAULT_MODEL = "openai/gpt-oss-120b"


class LLMService:
    """Interview generation service (OpenAI chat completions)."""

    def __init__(
        self,
        llm_client: LLMClient | None = None,
    ) -> None:
        # Live interview → OpenAI. CV analysis keeps Groq separately.
        openai_key = (
            os.environ.get("OPENAI_API_KEY", "").strip()
            or os.environ.get("INTERVIEW_LLM_API_KEY", "").strip()
        )
        if openai_key.startswith("sk-"):
            interview_key = openai_key
            interview_base = (
                os.environ.get("INTERVIEW_LLM_BASE_URL", "").strip()
                or "https://api.openai.com/v1"
            )
            model = (
                os.environ.get("INTERVIEW_LLM_MODEL", "").strip() or "gpt-4o-mini"
            )
            fallback_models: list[str] | None = []
            use_json = True
            provider = "openai"
        else:
            interview_key = os.environ.get("GROQ_API_KEY", "")
            interview_base = os.environ.get(
                "GROQ_BASE_URL", "https://api.groq.com/openai/v1"
            )
            model = os.environ.get(
                "INTERVIEW_GROQ_MODEL",
                os.environ.get("GROQ_MODEL", DEFAULT_MODEL),
            )
            fallback_env = os.environ.get("INTERVIEW_GROQ_FALLBACK_MODELS", "")
            fallback_models = (
                [item.strip() for item in fallback_env.split(",") if item.strip()]
                if fallback_env
                else None
            )
            use_json = True
            provider = "groq"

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

        self._llm_client = llm_client or GroqLLMClient(
            api_key=interview_key,
            model=model,
            base_url=interview_base,
            timeout=timeout,
            fallback_models=fallback_models,
            use_json_response_format=use_json,
        )
        logger.info(
            "LLMService initialized: provider=%s model=%s base_url=%s "
            "timeout=%.0fs live_timeout=%.0fs fallback_count=%s has_key=%s",
            provider,
            model,
            interview_base,
            timeout,
            self._live_timeout,
            len(fallback_models) if fallback_models is not None else "default",
            bool(interview_key),
        )

    @property
    def live_timeout(self) -> float:
        """Overall budget (seconds) for one live interview LLM turn."""
        return getattr(self, "_live_timeout", DEFAULT_INTERVIEW_LLM_TIMEOUT)

    def _live_budget(self):
        """Live lane + INTERVIEW_LLM_TIMEOUT; nests inside any gRPC-deadline budget."""
        return llm_call_budget(self.live_timeout, lane=LANE_LIVE)

    def generate_greeting(
        self,
        request: pb2.QuestionRequest,
        language_preference: str = "en",
    ) -> pb2.QuestionResponse:
        """Generate a friendly opening greeting (no technical questions).

        Falls back to a static bilingual script if the LLM fails.
        """
        with self._live_budget():
            return self._generate_greeting(request, language_preference)

    def _generate_greeting(
        self,
        request: pb2.QuestionRequest,
        language_preference: str = "en",
    ) -> pb2.QuestionResponse:
        start_time = time.monotonic()
        lang = language_preference if language_preference in ("en", "vi") else "en"
        jd_snippet = (request.job_description_text or "").strip()
        if context_budget_enabled_for_session(request.session_id or ""):
            jd_snippet = build_keyword_context(jd_text=jd_snippet)[:400]
        else:
            jd_snippet = jd_snippet[:800] or "(not specified)"
        if not jd_snippet:
            jd_snippet = "(not specified)"

        lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
            lang, LANGUAGE_SYSTEM_INSTRUCTIONS["en"]
        )
        system_prompt = f"{lang_instruction}\n\n{GREETING_SYSTEM_PROMPT}"
        user_prompt = GREETING_USER_TEMPLATE.format(
            language=lang,
            job_description=jd_snippet,
        )

        try:
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.3,
                max_tokens=1024,
            )
            text = parsed.get("question_text") or GREETING_FALLBACK[lang]
            if not isinstance(text, str) or not text.strip():
                text = GREETING_FALLBACK[lang]

            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.info(
                f"Greeting generated: session_id={request.session_id}, "
                f"language={lang}, time_ms={elapsed_ms}"
            )
            return pb2.QuestionResponse(
                question_id=str(uuid.uuid4()),
                question_text=text.strip(),
                topic="greeting",
                difficulty_level="none",
            )
        except Exception as e:
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.warning(
                f"Greeting generation failed after {elapsed_ms}ms, using fallback: {e}"
            )
            return pb2.QuestionResponse(
                question_id=str(uuid.uuid4()),
                question_text=GREETING_FALLBACK[lang],
                topic="greeting",
                difficulty_level="none",
            )

    def generate_question(
        self,
        request: pb2.QuestionRequest,
        language_preference: str = "en",
        interview_phase: str = "structured",
        conversation_history: list[ConversationEntry] | None = None,
    ) -> pb2.QuestionResponse:
        """Generate a contextually relevant interview question.

        Args:
            request: QuestionRequest with session context, job description, CV data, etc.
            language_preference: Language for the generated question ("en" or "vi").
            interview_phase: Current interview phase ("cv_discovery", "warm_up", "structured").
            conversation_history: Previous conversation entries for contextual follow-ups.

        Returns:
            QuestionResponse with generated question, topic, and difficulty level.

        Raises:
            LLMServiceError: If generation fails (timeout, LLM error, parse error).
        """
        with self._live_budget():
            return self._generate_question(
                request,
                language_preference=language_preference,
                interview_phase=interview_phase,
                conversation_history=conversation_history,
            )

    def _generate_question(
        self,
        request: pb2.QuestionRequest,
        language_preference: str = "en",
        interview_phase: str = "structured",
        conversation_history: list[ConversationEntry] | None = None,
    ) -> pb2.QuestionResponse:
        start_time = time.monotonic()
        if conversation_history is None:
            conversation_history = []

        use_budget = context_budget_enabled_for_session(request.session_id or "")
        cv_data = request.cv_data
        jd_text = request.job_description_text or ""
        compressed_summary = ""
        if use_budget:
            jd_for_prompt = build_keyword_context(
                jd_text=jd_text,
                cv_structured={
                    "skills": list(cv_data.skills) if cv_data.skills else [],
                    "experience": list(cv_data.experience) if cv_data.experience else [],
                    "education": list(cv_data.education) if cv_data.education else [],
                },
            )
            skills_kw = ", ".join(list(cv_data.skills)[:20]) if cv_data.skills else "not specified"
            exp_kw = build_keyword_context(
                cv_structured={"experience": list(cv_data.experience)[:5] if cv_data.experience else []}
            )
            edu_kw = "; ".join(list(cv_data.education)[:2]) if cv_data.education else "not specified"
            if len(conversation_history) > 5:
                dropped = conversation_history[:-5]
                compressed_summary = merge_compressed_summary("", dropped)
            recent = trim_recent_turns(conversation_history, n=5)
            history_for_prompt = list(recent)
        else:
            jd_for_prompt = jd_text[:3000]
            skills_kw = ", ".join(cv_data.skills) if cv_data.skills else "not specified"
            exp_kw = (
                "; ".join(cv_data.experience[:5]) if cv_data.experience else "not specified"
            )
            edu_kw = (
                "; ".join(cv_data.education[:3]) if cv_data.education else "not specified"
            )
            history_for_prompt = conversation_history

        # Build the user prompt from request data
        user_prompt = QUESTION_GENERATION_USER_TEMPLATE.format(
            question_index=request.question_index + 1,
            job_description=jd_for_prompt,
            competencies=", ".join(request.competencies) if request.competencies else "general",
            skills=skills_kw,
            experience=exp_kw,
            education=edu_kw,
        )

        # Build enhanced system prompt with language, conversational style, and phase context
        system_prompt = self._build_question_system_prompt(
            language_preference=language_preference,
            interview_phase=interview_phase,
            conversation_history=history_for_prompt,
            cv_data={
                "skills": list(cv_data.skills) if cv_data.skills else [],
                "experience": list(cv_data.experience) if cv_data.experience else [],
                "education": list(cv_data.education) if cv_data.education else [],
            },
        )

        covered_hint = build_covered_topics_hint(conversation_history)
        try:
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.3,
                max_tokens=2048,
            )
            question_text = parsed.get(
                "question_text", "Tell me about your relevant experience."
            )
            if not isinstance(question_text, str):
                question_text = str(question_text or "")

            accepted_dup = False
            remaining = remaining_llm_budget()
            regen_affordable = (
                remaining is None or remaining >= DUPLICATE_REGEN_MIN_SECONDS
            )
            if (
                use_budget
                and duplicate_question_guard_enabled()
                and is_duplicate_question(
                    question_text,
                    recent_turns=conversation_history,
                    compressed_summary=compressed_summary,
                )
            ):
                if not regen_affordable:
                    logger.info(
                        "interview.duplicate_regen_skipped session_id=%s "
                        "remaining_budget=%.1fs",
                        request.session_id,
                        remaining or 0.0,
                    )
                regen_prompt = (
                    user_prompt
                    + "\n\nIMPORTANT: Avoid repeating topics already covered. "
                    "Ask a clearly different question. Already covered hint: "
                    + (covered_hint or question_text[:120])
                )
                try:
                    if regen_affordable:
                        parsed2 = self._llm_client.generate_json(
                            system_prompt=system_prompt,
                            user_prompt=regen_prompt,
                            temperature=0.5,
                            max_tokens=2048,
                        )
                        q2 = parsed2.get("question_text") or question_text
                        if isinstance(q2, str) and q2.strip():
                            question_text = q2
                            parsed = {**parsed, **parsed2, "question_text": question_text}
                except Exception:  # noqa: BLE001
                    pass
                if is_duplicate_question(
                    question_text,
                    recent_turns=conversation_history,
                    compressed_summary=compressed_summary,
                ):
                    accepted_dup = True
                    logger.warning(
                        "interview.duplicate_question_accepted session_id=%s",
                        request.session_id,
                    )
            if use_budget:
                record_main_question(accepted_duplicate=accepted_dup)
                logger.info(
                    "context_budget.generate_question session_id=%s bucket=%s tokens≈%d",
                    request.session_id,
                    turn_count_bucket(len(conversation_history)),
                    estimate_prompt_tokens(system_prompt, user_prompt),
                )

            last_answer = ""
            for entry in reversed(conversation_history):
                role = getattr(entry, "role", None) or (
                    entry.get("role") if isinstance(entry, dict) else ""
                )
                if role == "candidate":
                    last_answer = (
                        getattr(entry, "text", None)
                        or (entry.get("text") if isinstance(entry, dict) else "")
                        or ""
                    )
                    break

            lang = language_preference if language_preference in ("en", "vi") else "en"
            question_text = scrub_ungrounded_proper_nouns(
                question_text,
                allowlist_sources=[jd_for_prompt, skills_kw, exp_kw, edu_kw],
                language=lang,
                answer_text=str(last_answer),
            )
            question_text = enforce_single_question(question_text)

            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.info(
                f"Question generated: session_id={request.session_id}, "
                f"index={request.question_index}, phase={interview_phase}, "
                f"language={language_preference}, time_ms={elapsed_ms}"
            )

            return pb2.QuestionResponse(
                question_id=str(uuid.uuid4()),
                question_text=question_text.strip()
                or "Tell me about your relevant experience.",
                topic=parsed.get("topic", "general"),
                difficulty_level=parsed.get("difficulty_level", "medium"),
                expected_concepts=[],
            )

        except GroqLLMClientError as e:
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            raise LLMServiceError(
                f"Question generation failed after {elapsed_ms}ms: {e}",
                operation="generate_question",
                session_id=request.session_id,
            ) from e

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

        user_prompt = ANSWER_EVALUATION_USER_TEMPLATE.format(
            question_text=request.question_text,
            answer_text=request.answer_text[:5000],  # Truncate very long answers
            job_description=request.job_description_text[:3000],
            competencies=", ".join(request.competencies) if request.competencies else "general",
        )

        # Build language-aware system prompt for evaluation
        system_prompt = self._build_evaluation_system_prompt(language_preference)

        try:
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.2,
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
        """Holistic Evidence Hunter pass over the full transcript."""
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

        # Format Q&A pairs for the prompt
        qa_lines = []
        for i, qa in enumerate(request.questions_and_answers, 1):
            qa_lines.append(
                f"Q{i}: {qa.question_text}\n"
                f"A{i}: {qa.answer_text}\n"
                f"Score: {qa.score}/10"
            )
        qa_pairs_text = "\n\n".join(qa_lines) if qa_lines else "No questions answered."

        user_prompt = SESSION_SUMMARY_USER_TEMPLATE.format(qa_pairs=qa_pairs_text)

        # Build language-aware system prompt for summary
        system_prompt = self._build_summary_system_prompt(language_preference)

        try:
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.2,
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

            overall_score = model.overall_score
            # Already one of the five literals: pydantic enforces the type and
            # SessionSummaryModel.derive_rating_when_invalid healed anything
            # off-spec from the score. The old re-derivation here was
            # unreachable twice over — validation rejected bad input upstream,
            # and the Literal made the `not in valid_ratings` guard always False.
            performance_rating = model.performance_rating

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

    def _build_question_system_prompt(
        self,
        language_preference: str,
        interview_phase: str,
        conversation_history: list[ConversationEntry],
        cv_data: dict | None = None,
    ) -> str:
        """Build an enhanced system prompt for question generation.

        Combines:
        - Language instruction (must respond in selected language)
        - Conversational style instruction
        - Phase-specific instructions from InterviewFlowManager
        - Adaptive behavior based on previous answer length
        - Base question generation prompt

        Args:
            language_preference: "en" or "vi".
            interview_phase: Current phase ("cv_discovery", "warm_up", "structured").
            conversation_history: Previous conversation entries.
            cv_data: Extracted CV data dict (optional).

        Returns:
            Combined system prompt string.
        """
        parts: list[str] = []

        # 1. Language instruction (always first)
        lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
            language_preference,
            LANGUAGE_SYSTEM_INSTRUCTIONS["en"],
        )
        parts.append(lang_instruction)

        # 2. Conversational style instruction
        parts.append(CONVERSATIONAL_STYLE_INSTRUCTION)

        # 3. Phase-specific instructions
        flow_manager = InterviewFlowManager()
        phase_context = flow_manager.get_phase_prompt_context(
            phase=interview_phase,
            cv_data=cv_data,
            conversation_history=conversation_history,
            language=language_preference,
        )
        parts.append(phase_context)

        # 4. Adaptive behavior based on previous answer length
        adaptive_instruction = self._get_adaptive_instruction(conversation_history)
        if adaptive_instruction:
            parts.append(adaptive_instruction)

        # 5. Base question generation prompt
        parts.append(QUESTION_GENERATION_SYSTEM_PROMPT)

        return "\n\n".join(parts)

    def _build_evaluation_system_prompt(self, language_preference: str) -> str:
        """Build a language-aware system prompt for answer evaluation."""
        return build_evaluation_system_prompt(language_preference)

    def _build_summary_system_prompt(self, language_preference: str) -> str:
        """Build a language-aware system prompt for session summary generation."""
        return build_summary_system_prompt(language_preference)

    def _get_adaptive_instruction(
        self,
        conversation_history: list[ConversationEntry],
    ) -> str:
        """Generate adaptive behavior instructions based on the most recent candidate answer.

        If the last candidate answer was brief (< BRIEF_ANSWER_THRESHOLD words),
        returns a probe instruction. If comprehensive (> COMPREHENSIVE_ANSWER_THRESHOLD words),
        returns an acknowledgment instruction.

        Args:
            conversation_history: Previous conversation entries.

        Returns:
            An adaptive instruction string, or empty string if no adaptation needed.
        """
        if not conversation_history:
            return ""

        # Find the last candidate answer
        last_candidate_answer = ""
        for entry in reversed(conversation_history):
            if entry.role == "candidate" and entry.text.strip():
                last_candidate_answer = entry.text.strip()
                break

        if not last_candidate_answer:
            return ""

        word_count = len(last_candidate_answer.split())

        if word_count < BRIEF_ANSWER_THRESHOLD:
            return (
                "The candidate gave a brief answer. Ask a follow-up probe to encourage "
                "them to elaborate on a specific aspect of their response."
            )
        elif word_count > COMPREHENSIVE_ANSWER_THRESHOLD:
            return (
                "The candidate gave a detailed answer. Briefly acknowledge their "
                "thorough response before presenting the next question."
            )

        return ""

    def _validate_language(self, text: str, expected: str) -> bool:
        """Heuristic check that the output text is in the expected language."""
        return validate_spoken_language(text, expected)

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
        """Close the owned Groq HTTP client when supported."""
        close = getattr(self._llm_client, "close", None)
        if callable(close):
            close()
        logger.info("LLMService shut down")


class LLMServiceError(Exception):
    """Raised when LLM service operations fail."""

    def __init__(
        self,
        message: str,
        operation: str | None = None,
        session_id: str | None = None,
    ) -> None:
        self.operation = operation
        self.session_id = session_id
        super().__init__(message)
