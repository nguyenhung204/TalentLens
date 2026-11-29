"""Greeting + question generation for LLMService (live lane, short budget)."""

from __future__ import annotations

import logging
import os
import time
import uuid

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from cv_analysis.llm_client import LLMClientError, remaining_llm_budget

from ..canary import context_budget_enabled_for_session
from ..context_budget import (
    sanitize_concepts,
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
from ..flow_manager import ConversationEntry, InterviewFlowManager
from ..question_gen import (
    BRIEF_ANSWER_THRESHOLD,
    COMPREHENSIVE_ANSWER_THRESHOLD,
    CONVERSATIONAL_STYLE_INSTRUCTION,
    build_greeting_template,
    clean_greeting_field,
    GREETING_SYSTEM_PROMPT,
    GREETING_USER_TEMPLATE,
    LANGUAGE_SYSTEM_INSTRUCTIONS,
    QUESTION_GENERATION_SYSTEM_PROMPT,
    QUESTION_GENERATION_USER_TEMPLATE,
)
from ..turn_routing.response_policy import validate_spoken_language
from .errors import LLMServiceError

logger = logging.getLogger(__name__)

# "template" (default): speak the reviewed fixed greeting — no LLM call, no risk of
# odd phrasing, ~1-2 s faster session start. "llm": personalised, with guards.
GREETING_MODE_ENV = "INTERVIEW_GREETING_MODE"
GREETING_MAX_WORDS = 110


def greeting_mode() -> str:
    return "llm" if os.environ.get(GREETING_MODE_ENV, "").strip().lower() == "llm" else "template"

# Skip the optional duplicate-question regen when less than this remains.
DUPLICATE_REGEN_MIN_SECONDS = 3.0


class QuestionGenerationMixin:
    """Requires ``self._llm_client`` and ``self._live_budget()`` (LLMService)."""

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
        company = clean_greeting_field(getattr(request, "company_name", ""))
        position = clean_greeting_field(getattr(request, "position_title", ""))
        template_text = build_greeting_template(lang, company, position)
        if greeting_mode() == "template":
            logger.info(
                "Greeting from template: session_id=%s language=%s", request.session_id, lang
            )
            return pb2.QuestionResponse(
                question_id=str(uuid.uuid4()),
                question_text=template_text,
                topic="greeting",
                difficulty_level="none",
            )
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
            company_name=company or "(not specified)",
            position_title=position or "(not specified)",
            job_description=jd_snippet,
        )

        try:
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.3,
                max_tokens=1024,
            )
            text = parsed.get("question_text") or template_text
            if not isinstance(text, str) or not text.strip():
                text = template_text
            elif len(text.split()) > GREETING_MAX_WORDS or not validate_spoken_language(
                text, lang
            ):
                # Never speak a rambling or wrong-language greeting.
                logger.warning(
                    "Greeting rejected (words=%d lang=%s); using template",
                    len(text.split()), lang,
                )
                text = template_text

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
                question_text=template_text,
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
                expected_concepts=sanitize_concepts(parsed.get("expected_concepts")),
            )

        except LLMClientError as e:
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            raise LLMServiceError(
                f"Question generation failed after {elapsed_ms}ms: {e}",
                operation="generate_question",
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
