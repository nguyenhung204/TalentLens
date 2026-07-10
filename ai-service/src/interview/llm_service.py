"""LLMService - LLM-based question generation, answer evaluation, and session summary.

Uses the Ollama HTTP API for LLM inference to:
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

import json
import logging
import time
import uuid
from typing import Any

import httpx

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from .flow_manager import ConversationEntry, InterviewFlowManager

logger = logging.getLogger(__name__)

# Timeout constraints from requirements (increased for CPU-only inference)
QUESTION_GENERATION_TIMEOUT = 120.0  # Increased from 10s for CPU inference
ANSWER_EVALUATION_TIMEOUT = 120.0  # Increased from 15s for CPU inference
SESSION_SUMMARY_TIMEOUT = 180.0  # Increased from 20s for CPU inference

# Default Ollama model
DEFAULT_MODEL = "llama3.2"

# --- Language and Conversational Style Instructions ---

LANGUAGE_SYSTEM_INSTRUCTIONS = {
    "vi": "You MUST respond entirely in Vietnamese (Tiếng Việt). Do not use any English.",
    "en": "You MUST respond entirely in English. Do not use any other language.",
}

CONVERSATIONAL_STYLE_INSTRUCTION = """You are a friendly, professional interviewer. \
Use natural conversational language. Reference the candidate's previous answers to \
create continuity. Vary your phrasing. Acknowledge good answers before moving on. \
Ask for elaboration on brief answers."""

# Adaptive behavior thresholds (word count)
BRIEF_ANSWER_THRESHOLD = 20
COMPREHENSIVE_ANSWER_THRESHOLD = 100

# --- System Prompts ---

QUESTION_GENERATION_SYSTEM_PROMPT = """You are an expert technical interviewer. Given a job description and candidate CV data, generate a single contextually relevant interview question.

Return ONLY valid JSON with the following fields:
- "question_text": the interview question (clear, specific, and relevant to the role)
- "topic": the topic area being assessed (e.g., "system design", "algorithms", "leadership")
- "difficulty_level": one of "easy", "medium", "hard"

The question should:
- Be relevant to both the job requirements and the candidate's background
- Test competencies needed for the role
- Be open-ended enough to allow detailed answers
- Progress in difficulty based on the question index

Return ONLY valid JSON. No other text or markdown formatting."""

QUESTION_GENERATION_USER_TEMPLATE = """Generate interview question #{question_index} for this session.

Job Description:
{job_description}

Competencies to assess: {competencies}

Candidate CV Data:
- Skills: {skills}
- Experience: {experience}
- Education: {education}"""

ANSWER_EVALUATION_SYSTEM_PROMPT = """You are an expert interview evaluator. Evaluate the candidate's answer to an interview question in the context of the job requirements.

Return ONLY valid JSON with the following fields:
- "score": a numeric score from 0.0 to 10.0 (0 = completely inadequate, 10 = exceptional)
- "strengths": a list of specific strengths demonstrated in the answer (at least 1 item)
- "weaknesses": a list of specific weaknesses or gaps in the answer (at least 1 item)
- "improvement_suggestions": a list of specific, actionable suggestions for improvement (at least 1 item)
- "follow_up_suggestion": a follow-up question that would probe deeper into the topic (single string)

Your evaluation should:
- Reference specific parts of the candidate's answer
- Be fair and constructive
- Consider relevance to the job description and required competencies
- Provide actionable feedback

Return ONLY valid JSON. No other text or markdown formatting."""

ANSWER_EVALUATION_USER_TEMPLATE = """Evaluate this candidate's answer:

Question: {question_text}

Candidate's Answer: {answer_text}

Job Description Context: {job_description}

Relevant Competencies: {competencies}"""

SESSION_SUMMARY_SYSTEM_PROMPT = """You are an expert interview evaluator providing a comprehensive session summary. Based on all the questions asked and answers provided during the interview session, generate an overall assessment.

Return ONLY valid JSON with the following fields:
- "overall_score": a numeric score from 0.0 to 10.0 representing overall performance
- "performance_rating": one of "excellent", "good", "average", "needs improvement", "poor"
- "summary_text": a 2-4 sentence narrative summary of the candidate's performance
- "strengths": a list of overall strengths demonstrated across all answers (at least 1 item)
- "areas_for_improvement": a list of areas where the candidate should improve (at least 1 item)
- "recommendations": a list of specific recommendations for the candidate's development (at least 1 item)

The rating scale:
- "excellent": score >= 8.5
- "good": score >= 7.0
- "average": score >= 5.0
- "needs improvement": score >= 3.0
- "poor": score < 3.0

Return ONLY valid JSON. No other text or markdown formatting."""

SESSION_SUMMARY_USER_TEMPLATE = """Generate a comprehensive session summary for the following interview:

Questions and Answers:
{qa_pairs}"""


class LLMService:
    """Generates interview questions, evaluates answers, and produces session summaries using Ollama.

    Uses the Ollama HTTP API (/api/generate) with synchronous non-streaming requests.
    Each method has a specific timeout aligned with platform requirements.

    Configuration:
        ollama_url: Base URL for Ollama API (default: http://ollama:11434, from OLLAMA_URL env var)
        model: Ollama model name to use (default: llama3.2)
    """

    def __init__(
        self,
        ollama_url: str = "http://ollama:11434",
        model: str = DEFAULT_MODEL,
    ) -> None:
        """Initialize the LLM service.

        Args:
            ollama_url: Base URL for the Ollama HTTP API.
            model: Name of the Ollama model to use.
        """
        self._ollama_url = ollama_url.rstrip("/")
        self._model = model
        # Use a shared client with the longest timeout as the base;
        # individual methods override with per-request timeouts
        self._client = httpx.Client(
            timeout=httpx.Timeout(SESSION_SUMMARY_TIMEOUT, connect=5.0)
        )
        logger.info(
            f"LLMService initialized: ollama_url={self._ollama_url}, model={self._model}"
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
        start_time = time.monotonic()
        if conversation_history is None:
            conversation_history = []

        # Build the user prompt from request data
        cv_data = request.cv_data
        user_prompt = QUESTION_GENERATION_USER_TEMPLATE.format(
            question_index=request.question_index + 1,
            job_description=request.job_description_text[:3000],  # Truncate for context window
            competencies=", ".join(request.competencies) if request.competencies else "general",
            skills=", ".join(cv_data.skills) if cv_data.skills else "not specified",
            experience="; ".join(cv_data.experience[:5]) if cv_data.experience else "not specified",
            education="; ".join(cv_data.education[:3]) if cv_data.education else "not specified",
        )

        # Build enhanced system prompt with language, conversational style, and phase context
        system_prompt = self._build_question_system_prompt(
            language_preference=language_preference,
            interview_phase=interview_phase,
            conversation_history=conversation_history,
            cv_data={
                "skills": list(cv_data.skills) if cv_data.skills else [],
                "experience": list(cv_data.experience) if cv_data.experience else [],
                "education": list(cv_data.education) if cv_data.education else [],
            },
        )

        try:
            raw_response = self._call_ollama(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                timeout=QUESTION_GENERATION_TIMEOUT,
            )
            parsed = self._parse_json_response(raw_response)

            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.info(
                f"Question generated: session_id={request.session_id}, "
                f"index={request.question_index}, phase={interview_phase}, "
                f"language={language_preference}, time_ms={elapsed_ms}"
            )

            return pb2.QuestionResponse(
                question_id=str(uuid.uuid4()),
                question_text=parsed.get("question_text", "Tell me about your relevant experience."),
                topic=parsed.get("topic", "general"),
                difficulty_level=parsed.get("difficulty_level", "medium"),
            )

        except (httpx.TimeoutException, httpx.HTTPError) as e:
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
            raw_response = self._call_ollama(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                timeout=ANSWER_EVALUATION_TIMEOUT,
            )
            parsed = self._parse_json_response(raw_response)

            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.info(
                f"Answer evaluated: session_id={request.session_id}, "
                f"question_id={request.question_id}, "
                f"score={parsed.get('score', 0)}, "
                f"language={language_preference}, time_ms={elapsed_ms}"
            )

            # Validate and clamp score to [0.0, 10.0]
            raw_score = parsed.get("score", 5.0)
            try:
                score = float(raw_score)
            except (TypeError, ValueError):
                score = 5.0
            score = max(0.0, min(10.0, score))

            # Ensure all list fields have at least one item
            strengths = self._ensure_non_empty_list(
                parsed.get("strengths", []),
                fallback="Attempted to answer the question",
            )
            weaknesses = self._ensure_non_empty_list(
                parsed.get("weaknesses", []),
                fallback="Answer could be more detailed",
            )
            improvements = self._ensure_non_empty_list(
                parsed.get("improvement_suggestions", []),
                fallback="Provide more specific examples",
            )
            follow_up = parsed.get("follow_up_suggestion", "")
            if not isinstance(follow_up, str):
                follow_up = str(follow_up)

            return pb2.EvaluationResponse(
                score=score,
                strengths=strengths,
                weaknesses=weaknesses,
                improvement_suggestions=improvements,
                follow_up_suggestion=follow_up,
            )

        except (httpx.TimeoutException, httpx.HTTPError) as e:
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            raise LLMServiceError(
                f"Answer evaluation failed after {elapsed_ms}ms: {e}",
                operation="evaluate_answer",
                session_id=request.session_id,
            ) from e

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
            raw_response = self._call_ollama(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                timeout=SESSION_SUMMARY_TIMEOUT,
            )
            parsed = self._parse_json_response(raw_response)

            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.info(
                f"Session summary generated: session_id={request.session_id}, "
                f"num_qa={len(request.questions_and_answers)}, "
                f"language={language_preference}, time_ms={elapsed_ms}"
            )

            # Validate and clamp overall score
            raw_score = parsed.get("overall_score", 5.0)
            try:
                overall_score = float(raw_score)
            except (TypeError, ValueError):
                overall_score = 5.0
            overall_score = max(0.0, min(10.0, overall_score))

            # Determine performance rating
            performance_rating = parsed.get("performance_rating", "")
            valid_ratings = {"excellent", "good", "average", "needs improvement", "poor"}
            if performance_rating not in valid_ratings:
                # Derive from score
                if overall_score >= 8.5:
                    performance_rating = "excellent"
                elif overall_score >= 7.0:
                    performance_rating = "good"
                elif overall_score >= 5.0:
                    performance_rating = "average"
                elif overall_score >= 3.0:
                    performance_rating = "needs improvement"
                else:
                    performance_rating = "poor"

            summary_text = parsed.get("summary_text", "")
            if not isinstance(summary_text, str) or not summary_text:
                summary_text = "Session completed. Please review individual question scores for details."

            strengths = self._ensure_non_empty_list(
                parsed.get("strengths", []),
                fallback="Completed the interview session",
            )
            areas_for_improvement = self._ensure_non_empty_list(
                parsed.get("areas_for_improvement", []),
                fallback="Continue practicing interview techniques",
            )
            recommendations = self._ensure_non_empty_list(
                parsed.get("recommendations", []),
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

        except (httpx.TimeoutException, httpx.HTTPError) as e:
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
        """Build a language-aware system prompt for answer evaluation.

        Args:
            language_preference: "en" or "vi".

        Returns:
            Combined system prompt string with language instruction prepended.
        """
        lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
            language_preference,
            LANGUAGE_SYSTEM_INSTRUCTIONS["en"],
        )
        return f"{lang_instruction}\n\n{ANSWER_EVALUATION_SYSTEM_PROMPT}"

    def _build_summary_system_prompt(self, language_preference: str) -> str:
        """Build a language-aware system prompt for session summary generation.

        Args:
            language_preference: "en" or "vi".

        Returns:
            Combined system prompt string with language instruction prepended.
        """
        lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
            language_preference,
            LANGUAGE_SYSTEM_INSTRUCTIONS["en"],
        )
        return f"{lang_instruction}\n\n{SESSION_SUMMARY_SYSTEM_PROMPT}"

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
        """Heuristic check that the output text is in the expected language.

        Uses character-based heuristics to determine if the text is likely
        in the expected language. Not perfect, but sufficient for retry logic.

        Args:
            text: The generated text to validate.
            expected: Expected language code ("vi" or "en").

        Returns:
            True if the text appears to be in the expected language, False otherwise.
        """
        if not text or not text.strip():
            # Empty text is considered valid (nothing to validate)
            return True

        if expected == "vi":
            # Vietnamese-specific diacritical characters
            vietnamese_chars = set("ăắằẳẵặâấầẩẫậđêếềểễệôốồổỗộơớờởỡợưứừửữựỳỷỹỵ"
                                   "ĂẮẰẲẴẶÂẤẦẨẪẬĐÊẾỀỂỄỆÔỐỒỔỖỘƠỚỜỞỠỢƯỨỪỬỮỰỲỶỸỴ")
            # Common Vietnamese words that indicate the text is in Vietnamese
            vietnamese_markers = ["của", "và", "là", "có", "được", "cho", "một",
                                  "trong", "này", "với", "không", "từ", "các",
                                  "đã", "người", "những", "theo", "về", "tại"]

            # Check for Vietnamese-specific characters
            has_vn_chars = any(ch in vietnamese_chars for ch in text)
            if has_vn_chars:
                return True

            # Check for common Vietnamese words
            text_lower = text.lower()
            has_vn_words = any(f" {word} " in f" {text_lower} " for word in vietnamese_markers)
            return has_vn_words

        elif expected == "en":
            # For English: check that text does NOT contain Vietnamese diacritics
            vietnamese_chars = set("ăắằẳẵặâấầẩẫậđêếềểễệôốồổỗộơớờởỡợưứừửữựỳỷỹỵ"
                                   "ĂẮẰẲẴẶÂẤẦẨẪẬĐÊẾỀỂỄỆÔỐỒỔỖỘƠỚỜỞỠỢƯỨỪỬỮỰỲỶỸỴ")
            vn_char_count = sum(1 for ch in text if ch in vietnamese_chars)
            # If more than 5% of characters are Vietnamese-specific, it's likely not English
            total_alpha = sum(1 for ch in text if ch.isalpha())
            if total_alpha == 0:
                return True
            vn_ratio = vn_char_count / total_alpha
            return vn_ratio < 0.05

        # Unknown language code — consider valid
        return True

    def _generate_with_language_retry(
        self,
        system_prompt: str,
        user_prompt: str,
        language: str,
        timeout: float,
        max_retries: int = 2,
    ) -> str:
        """Call the LLM and retry if output is in the wrong language.

        Makes an initial call, validates the language of the response, and retries
        up to max_retries times with an explicit correction instruction if the
        language is wrong. Returns the last attempt's response if all retries fail.

        Args:
            system_prompt: The system prompt for the LLM.
            user_prompt: The user prompt/query.
            language: Expected language code ("vi" or "en").
            timeout: Request timeout in seconds.
            max_retries: Maximum number of retry attempts (default: 2).

        Returns:
            The LLM response text (validated or last attempt if all retries fail).
        """
        # Map language codes to full names for correction instruction
        language_names = {"vi": "Vietnamese", "en": "English"}
        language_name = language_names.get(language, language)

        # Initial attempt
        response = self._call_ollama(system_prompt, user_prompt, timeout)

        if self._validate_language(response, language):
            return response

        # Retry with correction instruction
        for attempt in range(max_retries):
            correction = (
                f"Your previous response was not in {language_name}. "
                f"Please respond entirely in {language_name}."
            )
            corrected_prompt = f"{system_prompt}\n\n{correction}"

            logger.warning(
                f"Language validation failed (attempt {attempt + 1}/{max_retries}), "
                f"retrying with correction instruction. Expected: {language}"
            )

            response = self._call_ollama(corrected_prompt, user_prompt, timeout)

            if self._validate_language(response, language):
                return response

        # All retries failed — return last response to avoid infinite looping
        logger.warning(
            f"Language validation failed after {max_retries} retries. "
            f"Returning last response. Expected: {language}"
        )
        return response

    def _call_ollama(
        self,
        system_prompt: str,
        user_prompt: str,
        timeout: float,
    ) -> str:
        """Send a prompt to Ollama and return the raw LLM response text.

        Uses the /api/generate endpoint with streaming disabled.

        Args:
            system_prompt: The system prompt for the LLM.
            user_prompt: The user prompt/query.
            timeout: Request timeout in seconds.

        Returns:
            The raw text response from the LLM.
        """
        url = f"{self._ollama_url}/api/generate"
        payload = {
            "model": self._model,
            "prompt": user_prompt,
            "system": system_prompt,
            "stream": False,
            "options": {
                "temperature": 0.3,  # Moderate temperature for structured yet varied output
                "num_predict": 2048,
            },
        }

        logger.debug(f"Calling Ollama: model={self._model}, timeout={timeout}s")
        response = self._client.post(
            url,
            json=payload,
            timeout=httpx.Timeout(timeout, connect=5.0),
        )
        response.raise_for_status()

        data = response.json()
        return data.get("response", "")

    def _parse_json_response(self, raw_response: str) -> dict[str, Any]:
        """Parse the LLM response into a structured dictionary.

        Handles cases where the LLM may include extra text around the JSON.

        Args:
            raw_response: The raw text from the LLM.

        Returns:
            A dictionary with the parsed JSON data.

        Raises:
            LLMServiceError: If the response cannot be parsed as valid JSON.
        """
        text = raw_response.strip()

        # Try direct JSON parse first
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            pass

        # Try to find JSON within the response (between { and })
        start_idx = text.find("{")
        end_idx = text.rfind("}")
        if start_idx != -1 and end_idx != -1 and end_idx > start_idx:
            json_candidate = text[start_idx : end_idx + 1]
            try:
                return json.loads(json_candidate)
            except json.JSONDecodeError:
                pass

        # Try to find JSON within markdown code blocks
        if "```" in text:
            code_blocks = text.split("```")
            for block in code_blocks:
                block = block.strip()
                if block.startswith("json"):
                    block = block[4:].strip()
                if block.startswith("{"):
                    try:
                        return json.loads(block)
                    except json.JSONDecodeError:
                        continue

        raise LLMServiceError(
            f"Failed to parse LLM response as JSON. Raw response: {text[:500]}",
            operation="parse_response",
        )

    @staticmethod
    def _ensure_non_empty_list(items: Any, fallback: str) -> list[str]:
        """Ensure a list has at least one non-empty string item.

        Args:
            items: The list from the parsed LLM response (may be invalid type).
            fallback: A fallback string to use if the list is empty or invalid.

        Returns:
            A list with at least one string item.
        """
        if not isinstance(items, list):
            return [fallback]
        cleaned = [str(item) for item in items if item]
        return cleaned if cleaned else [fallback]

    def shutdown(self) -> None:
        """Close the HTTP client and release resources."""
        self._client.close()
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
