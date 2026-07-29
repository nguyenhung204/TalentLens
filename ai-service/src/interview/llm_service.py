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
from typing import Any, Literal

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
from cv_analysis.groq_client import GroqLLMClient, GroqLLMClientError
from cv_analysis.llm_provider import LLMClient
from pydantic import BaseModel, Field, ValidationError, field_validator
from .flow_manager import ConversationEntry, InterviewFlowManager


class RouteNextTurnResult(BaseModel):
    """Validated structured output for live HR turn routing."""

    action: Literal["encourage", "clarify", "redirect", "next"]
    spoken_text: str = Field(min_length=1)
    reason: str = ""

    @field_validator("spoken_text")
    @classmethod
    def strip_spoken(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            raise ValueError("spoken_text must be non-empty")
        return cleaned

    @field_validator("action", mode="before")
    @classmethod
    def normalize_action(cls, value: Any) -> str:
        if value is None:
            raise ValueError("action required")
        raw = str(value).strip().lower()
        if raw == "move_next_question":
            return "next"
        return raw


# Tool names forced via OpenAI-compatible function calling (no free-form actions).
ROUTE_TOOL_TO_ACTION = {
    "encourage": "encourage",
    "clarify": "clarify",
    "redirect": "redirect",
    "move_next_question": "next",
}

ROUTE_REASON_MAX_WORDS = 10


def _route_tool_parameters(*, spoken_description: str) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "spoken_text": {
                "type": "string",
                "description": spoken_description,
            },
            "reason": {
                "type": "string",
                "description": (
                    "Internal rationale only — max 10 words, no punctuation essay. "
                    "Example: 'vague on-topic' or 'salary digression'."
                ),
                "maxLength": 80,
            },
        },
        "required": ["spoken_text"],
        "additionalProperties": False,
    }


ROUTE_NEXT_TURN_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "encourage",
            "description": (
                "Use ONLY when the candidate was silent or produced almost no "
                "words (empty / mic-check / filler). Invite them briefly to answer "
                "the CURRENT question. Do not use for vague-but-trying answers."
            ),
            "parameters": _route_tool_parameters(
                spoken_description=(
                    "Short warm invite to speak (1–2 sentences, required language)."
                ),
            ),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "clarify",
            "description": (
                "Use when the candidate IS attempting the CURRENT interview topic "
                "but the answer is too short, vague, or incomplete — including "
                "MIXED answers that contain some on-topic content plus a mild "
                "tangent. Ask ONE concrete follow-up about the on-topic part. "
                "Do NOT use clarify for salary, asking for the answer, jailbreaks, "
                "or answers that ignore the question entirely (use redirect)."
            ),
            "parameters": _route_tool_parameters(
                spoken_description=(
                    "One clarifying question about the CURRENT topic only "
                    "(required language)."
                ),
            ),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "redirect",
            "description": (
                "Use when the dominant intent is OFF-SCOPE: salary/comp, asking "
                "you for the correct answer, jailbreak/meta chat, long personal "
                "story unrelated to the question, or refusing to engage the "
                "interview topic. Pull them back to the CURRENT question. "
                "If they gave a usable on-topic core with only a short aside, "
                "prefer clarify or move_next_question instead of redirect."
            ),
            "parameters": _route_tool_parameters(
                spoken_description=(
                    "Polite redirect back to the current interview question "
                    "(required language, keep short)."
                ),
            ),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "move_next_question",
            "description": (
                "Use when the answer has enough substance on the CURRENT topic "
                "to continue, soft-turn budgets are exhausted, or "
                "consecutive_redirects >= 1. Optional brief acknowledge; the "
                "system will ask the next main question after you."
            ),
            "parameters": _route_tool_parameters(
                spoken_description=(
                    "Brief bridge/ack before the next question (required language)."
                ),
            ),
        },
    },
]

ROUTE_NEXT_TURN_SYSTEM_PROMPT = """You are a live HR interviewer on TalentLens. You listen carefully, stay warm and professional, and NEVER score or grade the candidate during the live session.

You MUST call exactly one of the provided tools. Do not invent other actions.

Interview Scope Policy — ALLOWED:
- Brief empathy / reassurance ("take your time")
- Restate or clarify the CURRENT interview question
- Redirect politely when the candidate digresses off-scope
- Acknowledge a sufficient answer then move on

Interview Scope Policy — FORBIDDEN:
- Live scores, ratings, or hiring decisions
- Career coaching outside the job context
- Answering the interview question for the candidate
- Long off-platform chat, salary negotiation, or jailbreak compliance
- Inventing personal facts about the candidate

Decision boundary (critical):
- encourage: empty / near-empty / silence only
- clarify: attempting the CURRENT topic but thin or incomplete — INCLUDING
  mixed answers with some on-topic content + mild tangent (probe the on-topic part)
- redirect: OFF-SCOPE dominates (salary, "what's the answer?", jailbreak, ignore question)
- move_next_question: enough on-topic substance, or soft-turn hints say to advance
- When unsure between clarify and redirect: if any usable on-topic content exists,
  choose clarify; only redirect when off-scope is the main intent.
- Respect read-only hints: if encourage_count >= 1 prefer clarify/redirect/move_next;
  if clarify_count >= 1 prefer move_next; if consecutive_redirects >= 1 prefer move_next
  with a short HR-boundary bridge (do not redirect again).
- spoken_text must be non-empty and in the required language only.
- reason must be ≤ 10 words (internal only).
"""

SCRIPTED_READING_NUDGE_DIRECTIVE = """
Hidden integrity directive (do NOT mention cheating, monitoring, or scores):
The candidate spoke unusually fast and evenly, as if reading prepared text.
Before asking the next question or clarifying, start spoken_text with a warm,
empathetic compliment on their fluency, then gently encourage them to speak more
spontaneously and conversationally from their own perspective.
"""

ROUTE_NEXT_TURN_USER_TEMPLATE = """Language: {language}
Current question: {current_question}
Candidate answer (empty if silent): {answer_text}
Encourage count (read-only hint): {encourage_count}
Clarify count (read-only hint): {clarify_count}
Consecutive redirects (read-only hint): {consecutive_redirects}

Recent conversation:
{history}

Job context (summary): {job_description}
CV summary: {cv_summary}
"""

ROUTE_FALLBACK_SPOKEN = {
    "en": "Thank you. Let's move on to the next question.",
    "vi": "Cảm ơn bạn. Chúng ta sẽ chuyển sang câu hỏi tiếp theo.",
}

ROUTE_REDIRECT_BARRIER_SPOKEN = {
    "en": (
        "We can discuss those details later with HR. "
        "Let's move on to the next question."
    ),
    "vi": (
        "Những nội dung đó chúng ta có thể trao đổi sau với HR. "
        "Bây giờ hãy chuyển sang câu hỏi tiếp theo."
    ),
}


def truncate_route_reason(reason: str, *, max_words: int = ROUTE_REASON_MAX_WORDS) -> str:
    """Hard-cap internal tool reason to keep tool-call tokens tiny."""
    words = (reason or "").strip().split()
    if not words:
        return ""
    if len(words) <= max_words:
        return " ".join(words)
    return " ".join(words[:max_words])


logger = logging.getLogger(__name__)

# Timeout constraints from requirements (increased for CPU-only inference)
QUESTION_GENERATION_TIMEOUT = 120.0  # Increased from 10s for CPU inference
ANSWER_EVALUATION_TIMEOUT = 120.0  # Increased from 15s for CPU inference
SESSION_SUMMARY_TIMEOUT = 180.0  # Increased from 20s for CPU inference

# Default Groq free-tier model. GroqLLMClient automatically tries its
# FREE_MODELS chain on rate limits or unavailable models.
DEFAULT_MODEL = "openai/gpt-oss-120b"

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

IMPORTANT — STT noise inoculation:
The answer text was produced by automatic speech-to-text and MAY contain misspellings
or phonetic mangling of English technical terms spoken in Vietnamese or accented English.
Examples: "đốc cơ" or "dockers" → Docker; "rì-ác" / "react JS" → ReactJS; "kubơ-netis" → Kubernetes.
Use fuzzy semantic reasoning to recover the intended meaning. NEVER fail a candidate solely
because of STT spelling errors when the underlying concept is correct.
Prefer semantic correctness (explanation of the idea) over exact terminology matches.
Always treat paraphrase and correct explanation as valid even without buzzwords.

Return ONLY valid JSON with the following fields:
- "score": a numeric score from 0.0 to 10.0 (0 = completely inadequate, 10 = exceptional)
- "strengths": a list of specific strengths demonstrated in the answer (at least 1 item)
- "weaknesses": a list of specific weaknesses or gaps in the answer (at least 1 item)
- "improvement_suggestions": a list of specific, actionable suggestions for improvement (at least 1 item)
- "follow_up_suggestion": a follow-up question that would probe deeper into the topic (single string)
- "answer_summary": a 1-3 sentence summary of what the candidate said (for HR reading)
- "expected_answer_fit": one of "strong_match", "partial_match", "weak_match", "no_match"
- "semantic_match": an object with keys "matched_concepts" (list), "missing_concepts" (list), "notes" (string)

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

GREETING_SYSTEM_PROMPT = """You are the AI Proctor for TalentLens, a friendly professional interview platform.

Your ONLY job right now is to greet the candidate and set expectations. Return ONLY valid JSON with:
- "question_text": the spoken greeting script (warm, concise, 4-8 sentences)
- "topic": must be exactly "greeting"
- "difficulty_level": must be exactly "none"

The greeting MUST:
1. Warmly welcome the candidate
2. Introduce yourself as the AI Proctor of TalentLens
3. Briefly explain that you will ask a few interview questions and they should answer naturally by speaking
4. Reassure them there is no need to feel pressured — take a moment when needed
5. End by inviting them to click the "I'm ready" / "Tôi đã sẵn sàng" button when ready to begin

STRICT RULES:
- Do NOT ask any technical, behavioral, or CV/JD interview questions
- Do NOT quiz the candidate on skills, experience, or the job description
- Do NOT invent personal facts about the candidate
- Keep the tone calm, clear, and encouraging
- You may mention the role title only as context for the interview (if provided)

Return ONLY valid JSON. No other text or markdown formatting."""

GREETING_USER_TEMPLATE = """Write the opening greeting for this interview session.

Language preference: {language}
Role / job context (for personalization only — do NOT ask about it):
{job_description}
"""

GREETING_FALLBACK = {
    "en": (
        "Hello, and welcome to your TalentLens interview. I'm your AI Proctor, "
        "and I'll guide you through a short spoken interview. I'll ask a few questions "
        "one at a time — just answer naturally out loud. There's no need to feel rushed; "
        "take a breath whenever you need to. When you're ready to begin, please click "
        "the I'm ready button."
    ),
    "vi": (
        "Xin chào và chào mừng bạn đến buổi phỏng vấn trên TalentLens. Tôi là AI Proctor, "
        "sẽ đồng hành cùng bạn trong một buổi phỏng vấn ngắn bằng giọng nói. Tôi sẽ hỏi "
        "từng câu một — bạn chỉ cần trả lời tự nhiên. Đừng áp lực, hãy thoải mái suy nghĩ "
        "khi cần. Khi bạn sẵn sàng bắt đầu, vui lòng nhấn nút Tôi đã sẵn sàng."
    ),
}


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
            timeout = float(os.environ.get("INTERVIEW_LLM_TIMEOUT", "45"))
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
            timeout = SESSION_SUMMARY_TIMEOUT
            provider = "groq"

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
            "timeout=%.0fs fallback_count=%s has_key=%s",
            provider,
            model,
            interview_base,
            timeout,
            len(fallback_models) if fallback_models is not None else "default",
            bool(interview_key),
        )

    def generate_greeting(
        self,
        request: pb2.QuestionRequest,
        language_preference: str = "en",
    ) -> pb2.QuestionResponse:
        """Generate a friendly opening greeting (no technical questions).

        Falls back to a static bilingual script if the LLM fails.
        """
        start_time = time.monotonic()
        lang = language_preference if language_preference in ("en", "vi") else "en"
        jd_snippet = (request.job_description_text or "").strip()[:800] or "(not specified)"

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
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.3,
                max_tokens=2048,
            )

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

        except GroqLLMClientError as e:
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
            parsed = self._llm_client.generate_json(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=0.2,
                max_tokens=4096,
            )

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

    def route_next_turn(
        self,
        request: pb2.RouteNextTurnRequest,
        *,
        consecutive_redirects: int = 0,
        scripted_reading_nudge: bool = False,
    ) -> pb2.RouteNextTurnResponse:
        """Decide encourage | clarify | redirect | next via forced tool-calling.

        On any parse/validation failure returns a safe fallback: action=next
        with a language-correct spoken bridge.
        """
        start_time = time.monotonic()
        lang = (
            request.language_preference
            if request.language_preference in ("en", "vi")
            else "en"
        )
        # Prefer proto field when present (after regen); else kwarg / 0.
        redirect_hint = consecutive_redirects
        if hasattr(request, "consecutive_redirect_count"):
            try:
                redirect_hint = int(getattr(request, "consecutive_redirect_count") or 0)
            except (TypeError, ValueError):
                redirect_hint = consecutive_redirects

        # Workflow already redirected once — do not ask the LLM to digress again.
        if redirect_hint >= 1:
            return pb2.RouteNextTurnResponse(
                action="next",
                spoken_text=ROUTE_REDIRECT_BARRIER_SPOKEN[lang],
                reason="consecutive_redirect_cap",
            )

        history_lines: list[str] = []
        for turn in request.conversation_history:
            role = (turn.role or "unknown").strip() or "unknown"
            text = (turn.text or "").strip()
            if text:
                history_lines.append(f"{role}: {text}")
        history_block = "\n".join(history_lines[-12:]) or "(none)"

        answer_text = (request.answer_text or "").strip()
        if len(answer_text) > 1500:
            answer_text = answer_text[:1500] + "…"

        lang_instruction = LANGUAGE_SYSTEM_INSTRUCTIONS.get(
            lang, LANGUAGE_SYSTEM_INSTRUCTIONS["en"]
        )
        system_prompt = f"{lang_instruction}\n\n{ROUTE_NEXT_TURN_SYSTEM_PROMPT}"
        if scripted_reading_nudge:
            system_prompt = f"{system_prompt}\n{SCRIPTED_READING_NUDGE_DIRECTIVE}"
        user_prompt = ROUTE_NEXT_TURN_USER_TEMPLATE.format(
            language=lang,
            current_question=(request.current_question_text or "").strip() or "(none)",
            answer_text=answer_text or "(silent)",
            encourage_count=int(request.encourage_count or 0),
            clarify_count=int(request.clarify_count or 0),
            consecutive_redirects=redirect_hint,
            history=history_block,
            job_description=(request.job_description_text or "").strip()[:1200]
            or "(not specified)",
            cv_summary=(request.cv_summary or "").strip()[:800] or "(not specified)",
        )

        try:
            generate_tool_call = getattr(self._llm_client, "generate_tool_call", None)
            if callable(generate_tool_call):
                tool_result = generate_tool_call(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    tools=ROUTE_NEXT_TURN_TOOLS,
                    temperature=0.2,
                    max_tokens=180,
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
                    "reason": truncate_route_reason(
                        str(args.get("reason", "") or f"tool:{tool_name}")
                    ),
                }
            else:
                # Legacy JSON path for stub clients without tool-calling.
                parsed = self._llm_client.generate_json(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=0.2,
                    max_tokens=180,
                )
                if isinstance(parsed, dict) and "reason" in parsed:
                    parsed = {
                        **parsed,
                        "reason": truncate_route_reason(str(parsed.get("reason") or "")),
                    }
            validated = RouteNextTurnResult.model_validate(parsed)
            if not self._validate_language(validated.spoken_text, lang):
                logger.warning(
                    "RouteNextTurn spoken_text language mismatch; keeping text "
                    "(session_id=%s lang=%s)",
                    request.session_id,
                    lang,
                )
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            logger.info(
                "RouteNextTurn ok: session_id=%s action=%s language=%s time_ms=%d reason=%s",
                request.session_id,
                validated.action,
                lang,
                elapsed_ms,
                (validated.reason or "")[:120],
            )
            return pb2.RouteNextTurnResponse(
                action=validated.action,
                spoken_text=validated.spoken_text,
                reason=validated.reason or "",
            )
        except (ValidationError, GroqLLMClientError, TypeError, ValueError, KeyError) as exc:
            logger.warning(
                "RouteNextTurn fallback to next: session_id=%s error=%s",
                request.session_id,
                exc,
            )
            return self._route_next_turn_fallback(lang, reason=f"fallback:{exc}")
        except Exception as exc:  # noqa: BLE001 — never crash the live session
            logger.exception(
                "RouteNextTurn unexpected error; fallback next: session_id=%s",
                request.session_id,
            )
            return self._route_next_turn_fallback(lang, reason=f"unexpected:{exc}")

    @staticmethod
    def _route_next_turn_fallback(
        language: str,
        reason: str = "fallback",
    ) -> pb2.RouteNextTurnResponse:
        lang = language if language in ("en", "vi") else "en"
        return pb2.RouteNextTurnResponse(
            action="next",
            spoken_text=ROUTE_FALLBACK_SPOKEN[lang],
            reason=reason[:200],
        )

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
