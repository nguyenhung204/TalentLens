"""InterviewFlowManager for adaptive conversational interview phases.

Determines the current interview phase and generates phase-appropriate prompts
based on session context (CV presence, language preference, conversation history).

Phases:
- cv_discovery: When CV is present, discusses CV content (2-4 questions)
- warm_up: When no CV, collects candidate background info (2-3 questions)
- structured: Main interview questions after discovery/warm-up completes
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field

logger = logging.getLogger(__name__)

# Phase constants
PHASE_CV_DISCOVERY = "cv_discovery"
PHASE_WARM_UP = "warm_up"
PHASE_STRUCTURED = "structured"

# Question bounds per phase
CV_DISCOVERY_MIN_QUESTIONS = 2
CV_DISCOVERY_MAX_QUESTIONS = 4
WARM_UP_MIN_QUESTIONS = 2
WARM_UP_MAX_QUESTIONS = 3

# Per-turn character cap when rendering conversation history into a prompt.
# Upstream (LLMService) already trims the number of turns via the context
# budget; this only stops one rambling turn from dominating the prompt.
MAX_TURN_CHARS_FOR_PROMPT = 600


@dataclass
class ConversationEntry:
    """A single entry in the conversation history.

    Attributes:
        role: The speaker role - "interviewer" or "candidate".
        text: The text content of the message.
    """

    role: str
    text: str


@dataclass
class InterviewPhaseState:
    """Tracks the current state of an interview phase.

    Attributes:
        phase: Current phase identifier ("cv_discovery", "warm_up", or "structured").
        questions_asked: Number of questions asked in the current phase.
        min_questions: Minimum questions required before transition is allowed.
        max_questions: Maximum questions before forced transition.
        candidate_context: Accumulated structured info about the candidate.
        conversation_history: Full conversation history for the current phase.
    """

    phase: str = PHASE_STRUCTURED
    questions_asked: int = 0
    min_questions: int = 0
    max_questions: int = 0
    candidate_context: dict = field(default_factory=dict)
    conversation_history: list[ConversationEntry] = field(default_factory=list)


class InterviewFlowManager:
    """Determines the current interview phase and generates phase-appropriate prompts."""

    def determine_phase(
        self,
        has_cv: bool,
        questions_asked: int,
        current_phase: str,
        skip_requested: bool,
    ) -> str:
        """Returns the appropriate phase based on session state.

        Logic:
        - If questions_asked=0 and not skip_requested: return cv_discovery if has_cv else warm_up
        - If should_transition returns true for current_phase: return structured
        - Otherwise: return current_phase

        Args:
            has_cv: Whether the candidate uploaded a CV.
            questions_asked: Number of questions asked in the current phase.
            current_phase: The current phase identifier.
            skip_requested: Whether the candidate requested to skip the current phase.

        Returns:
            The phase identifier string.
        """
        if questions_asked == 0 and not skip_requested:
            return PHASE_CV_DISCOVERY if has_cv else PHASE_WARM_UP

        if self.should_transition(current_phase, questions_asked, skip_requested):
            return PHASE_STRUCTURED

        return current_phase

    def should_transition(
        self,
        phase: str,
        questions_asked: int,
        skip_requested: bool = False,
    ) -> bool:
        """Determines if the current phase is complete and should transition.

        Rules:
        - cv_discovery: False when questions_asked < 2, True when questions_asked >= 4,
          True when skip_requested=True
        - warm_up: False when questions_asked < 2, True when questions_asked >= 3

        Args:
            phase: The current phase identifier.
            questions_asked: Number of questions asked in this phase.
            skip_requested: Whether the candidate requested to skip.

        Returns:
            True if the phase should transition to the next phase.
        """
        if phase == PHASE_CV_DISCOVERY:
            if skip_requested:
                return True
            if questions_asked < CV_DISCOVERY_MIN_QUESTIONS:
                return False
            if questions_asked >= CV_DISCOVERY_MAX_QUESTIONS:
                return True
            return False

        if phase == PHASE_WARM_UP:
            if questions_asked < WARM_UP_MIN_QUESTIONS:
                return False
            if questions_asked >= WARM_UP_MAX_QUESTIONS:
                return True
            return False

        # structured phase never transitions via this method
        return False

    def get_phase_prompt_context(
        self,
        phase: str,
        cv_data: dict | None,
        conversation_history: list[ConversationEntry],
        language: str,
    ) -> str:
        """Returns phase-specific prompt instructions for the LLM.

        Context included per phase:
        - cv_discovery: CV content + conversation history
        - warm_up: conversation history + open-ended background instructions
        - structured: compiled candidate context

        Args:
            phase: The current phase identifier.
            cv_data: Extracted CV data (skills, experience, projects), or None.
            conversation_history: List of conversation entries so far.
            language: Language preference ("en" or "vi").

        Returns:
            A prompt context string with phase-specific instructions.
        """
        history_text = self._format_conversation_history(conversation_history)

        if phase == PHASE_CV_DISCOVERY:
            cv_content = self._format_cv_data(cv_data)
            return (
                f"You are in the CV Discovery phase. "
                f"Ask questions that reference specific content from the candidate's CV.\n\n"
                f"CV Content:\n{cv_content}\n\n"
                f"Conversation History:\n{history_text}\n\n"
                f"CRITICAL RULE: ask EXACTLY ONE question (end after the first '?'). "
                f"Open with a short varied acknowledge (echo a candidate keyword when possible). "
                f"Only name schools/companies that appear in the CV above — never invent "
                f"organization names from speech-to-text noise.\n"
                f"Generate your next question based on the CV content and the candidate's "
                f"previous answers. Language: {language}."
            )

        if phase == PHASE_WARM_UP:
            return (
                f"You are in the Warm-Up phase. "
                f"Ask open-ended questions to learn about the candidate's professional "
                f"background, skills, and experience. Avoid redundant questions based on "
                f"what has already been discussed.\n\n"
                f"Conversation History:\n{history_text}\n\n"
                f"CRITICAL RULE: ask EXACTLY ONE question (end after the first '?'). "
                f"Open with a short varied acknowledge; do not invent school or company names.\n"
                f"Generate your next open-ended background question. Language: {language}."
            )

        if phase == PHASE_STRUCTURED:
            dialogue_text = self._format_dialogue_exchanges(conversation_history)
            last_answer = self._last_candidate_answer(conversation_history)
            return (
                f"You are in the Structured Questioning phase. "
                f"Generate a targeted technical or behavioral question that builds "
                f"on what the candidate has already said.\n\n"
                f"Conversation so far — each answer is shown under the question it "
                f"responded to:\n{dialogue_text}\n\n"
                f"Most recent candidate answer:\n{last_answer or '(none yet)'}\n\n"
                f"Anchor your next question in a specific detail the candidate "
                f"actually mentioned (a technology, a project, a trade-off, a "
                f"number). Do not re-ask a topic already covered above.\n"
                f"CRITICAL RULE: ask EXACTLY ONE question (end after the first '?'). "
                f"Open with a short varied acknowledge (echo a candidate keyword). "
                f"Never invent school/company names from STT hallucinations.\n\n"
                f"Language: {language}."
            )

        logger.error(f"Unknown phase: {phase}. Defaulting to structured.")
        return f"Generate a technical or behavioral interview question. Language: {language}."

    def compile_candidate_context(
        self,
        conversation_history: list[ConversationEntry],
    ) -> dict:
        """Compiles gathered information from conversation into structured context.

        Extracts structured candidate information from conversation history,
        including skills mentioned, experience described, and topics discussed.

        Args:
            conversation_history: List of conversation entries.

        Returns:
            A dictionary with structured candidate information.
        """
        skills: list[str] = []
        experiences: list[str] = []
        topics_discussed: list[str] = []

        for entry in conversation_history:
            if entry.role == "candidate" and entry.text.strip():
                # Extract candidate responses as experience/context items
                experiences.append(entry.text.strip())
            elif entry.role == "interviewer" and entry.text.strip():
                # Track what topics were asked about
                topics_discussed.append(entry.text.strip())

        context: dict = {}
        if experiences:
            context["experiences"] = experiences
        if topics_discussed:
            context["topics_discussed"] = topics_discussed
        if skills:
            context["skills"] = skills

        return context

    def _clip_turn(self, text: str) -> str:
        """Clip a single conversation turn for prompt inclusion."""
        cleaned = (text or "").strip()
        if len(cleaned) > MAX_TURN_CHARS_FOR_PROMPT:
            return cleaned[:MAX_TURN_CHARS_FOR_PROMPT].rstrip() + "…"
        return cleaned

    def _format_dialogue_exchanges(
        self,
        conversation_history: list[ConversationEntry],
    ) -> str:
        """Render history as ordered interviewer→candidate exchanges.

        Keeps each answer attached to the question it responded to. The
        previous structured-phase context flattened history into two
        independent lists (every answer, every question), which destroyed
        that pairing — the model could not tell which answer belonged to
        which question, so follow-ups read as if it had not been listening.

        Consecutive interviewer turns (a question plus an encourage or
        clarify soft-turn) stay inside the same exchange, so the model can
        see it has already probed that topic.
        """
        if not conversation_history:
            return "(No conversation history yet)"

        lines: list[str] = []
        exchange = 0
        awaiting_answer = False

        for entry in conversation_history:
            text = self._clip_turn(entry.text)
            if not text:
                continue
            if entry.role == "interviewer":
                if not awaiting_answer:
                    exchange += 1
                    lines.append(f"Exchange {exchange}:")
                lines.append(f"  Interviewer: {text}")
                awaiting_answer = True
            else:
                if not lines:
                    exchange += 1
                    lines.append(f"Exchange {exchange}:")
                lines.append(f"  Candidate: {text}")
                awaiting_answer = False

        if not lines:
            return "(No conversation history yet)"
        return "\n".join(lines)

    def _last_candidate_answer(
        self,
        conversation_history: list[ConversationEntry],
    ) -> str:
        """Return the most recent non-blank candidate answer, clipped."""
        for entry in reversed(conversation_history):
            if entry.role == "candidate":
                text = self._clip_turn(entry.text)
                if text:
                    return text
        return ""

    def _format_conversation_history(
        self,
        conversation_history: list[ConversationEntry],
    ) -> str:
        """Formats conversation history into a readable string."""
        if not conversation_history:
            return "(No conversation history yet)"

        lines = []
        for entry in conversation_history:
            role_label = "Interviewer" if entry.role == "interviewer" else "Candidate"
            lines.append(f"{role_label}: {entry.text}")
        return "\n".join(lines)

    def _format_cv_data(self, cv_data: dict | None) -> str:
        """Formats CV data into a readable string for prompt inclusion."""
        if not cv_data:
            return "(No CV data available)"

        parts = []
        if "skills" in cv_data:
            parts.append(f"Skills: {', '.join(cv_data['skills'])}")
        if "experience" in cv_data:
            for exp in cv_data["experience"]:
                if isinstance(exp, dict):
                    parts.append(
                        f"Experience: {exp.get('title', '')} at {exp.get('company', '')}"
                    )
                else:
                    parts.append(f"Experience: {exp}")
        if "projects" in cv_data:
            for proj in cv_data["projects"]:
                if isinstance(proj, dict):
                    parts.append(f"Project: {proj.get('name', '')} - {proj.get('description', '')}")
                else:
                    parts.append(f"Project: {proj}")
        if "education" in cv_data:
            for edu in cv_data["education"]:
                if isinstance(edu, dict):
                    parts.append(
                        f"Education: {edu.get('degree', '')} at {edu.get('institution', '')}"
                    )
                else:
                    parts.append(f"Education: {edu}")

        return "\n".join(parts) if parts else "(No structured CV data)"

    def _format_candidate_context(self, candidate_context: dict) -> str:
        """Formats compiled candidate context into a readable string."""
        if not candidate_context:
            return "(No candidate context available)"

        parts = []
        if "experiences" in candidate_context:
            parts.append("Candidate's responses:")
            for exp in candidate_context["experiences"]:
                parts.append(f"  - {exp}")
        if "topics_discussed" in candidate_context:
            parts.append("Topics already discussed:")
            for topic in candidate_context["topics_discussed"]:
                parts.append(f"  - {topic}")
        if "skills" in candidate_context:
            parts.append(f"Skills mentioned: {', '.join(candidate_context['skills'])}")

        return "\n".join(parts) if parts else "(No structured context)"
