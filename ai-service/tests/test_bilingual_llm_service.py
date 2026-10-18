"""Property-based tests for bilingual LLM service behavior.

Tests cover language instruction injection, adaptive behavior based on answer length,
and language retry logic bounds.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from hypothesis import given, settings, assume
from hypothesis import strategies as st

# Ensure src is importable
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from interview.flow_manager import ConversationEntry
from interview.llm_service import (
    BRIEF_ANSWER_THRESHOLD,
    COMPREHENSIVE_ANSWER_THRESHOLD,
    LANGUAGE_SYSTEM_INSTRUCTIONS,
    LLMService,
)

from tests.fakes import FakeLLMClient
from interview.evaluation.session_prompts import EVALUATION_LANGUAGE_INSTRUCTIONS


# --- Strategies ---

def _words_strategy(min_words: int, max_words: int) -> st.SearchStrategy[str]:
    """Generate text with a word count in [min_words, max_words]."""
    # Generate a list of simple words, then join with spaces
    word = st.text(
        alphabet=st.characters(whitelist_categories=("L",), min_codepoint=97, max_codepoint=122),
        min_size=2,
        max_size=10,
    )
    return st.lists(word, min_size=min_words, max_size=max_words).map(" ".join)


# Brief answers: word count < BRIEF_ANSWER_THRESHOLD (i.e., 1 to 19 words)
brief_answer_strategy = _words_strategy(1, BRIEF_ANSWER_THRESHOLD - 1)

# Comprehensive answers: word count > COMPREHENSIVE_ANSWER_THRESHOLD (i.e., 101+ words)
comprehensive_answer_strategy = _words_strategy(
    COMPREHENSIVE_ANSWER_THRESHOLD + 1, COMPREHENSIVE_ANSWER_THRESHOLD + 50
)

# Medium answers: BRIEF_ANSWER_THRESHOLD <= word count <= COMPREHENSIVE_ANSWER_THRESHOLD
medium_answer_strategy = _words_strategy(BRIEF_ANSWER_THRESHOLD, COMPREHENSIVE_ANSWER_THRESHOLD)


# --- Property 9: Answer length drives adaptive prompt behavior ---
# Validates: Requirements 5.3, 5.4


class TestAnswerLengthAdaptiveBehavior:
    """Property 9: Answer length drives adaptive prompt behavior.

    **Validates: Requirements 5.3, 5.4**

    For any candidate answer:
    - Brief answers (< 20 words) trigger a probe/elaboration instruction
    - Comprehensive answers (> 100 words) trigger an acknowledgment instruction
    - Medium answers (20-100 words) produce an empty string (no adaptive instruction)
    """

    def setup_method(self) -> None:
        """Create LLMService instance for testing adaptive instruction logic."""
        self.service = LLMService.__new__(LLMService)

    @given(answer_text=brief_answer_strategy)
    @settings(max_examples=100)
    def test_brief_answer_triggers_probe_instruction(self, answer_text: str) -> None:
        """Brief answers (word count < 20) must trigger probe-related instruction.

        **Validates: Requirements 5.3**
        """
        # Ensure the generated text is genuinely brief
        word_count = len(answer_text.split())
        assume(word_count > 0 and word_count < BRIEF_ANSWER_THRESHOLD)

        conversation_history = [
            ConversationEntry(role="interviewer", text="Tell me about your experience."),
            ConversationEntry(role="candidate", text=answer_text),
        ]

        result = self.service._get_adaptive_instruction(conversation_history)

        # Must contain probe-related keywords
        assert result != "", (
            f"Expected probe instruction for brief answer ({word_count} words), got empty string"
        )
        result_lower = result.lower()
        assert "brief" in result_lower or "follow-up" in result_lower or "elaborate" in result_lower, (
            f"Probe instruction missing expected keywords. Got: {result}"
        )

    @given(answer_text=comprehensive_answer_strategy)
    @settings(max_examples=100)
    def test_comprehensive_answer_triggers_acknowledgment_instruction(
        self, answer_text: str
    ) -> None:
        """Comprehensive answers (word count > 100) must trigger acknowledgment instruction.

        **Validates: Requirements 5.4**
        """
        word_count = len(answer_text.split())
        assume(word_count > COMPREHENSIVE_ANSWER_THRESHOLD)

        conversation_history = [
            ConversationEntry(role="interviewer", text="Tell me about your experience."),
            ConversationEntry(role="candidate", text=answer_text),
        ]

        result = self.service._get_adaptive_instruction(conversation_history)

        # Must contain acknowledgment-related keywords
        assert result != "", (
            f"Expected acknowledgment instruction for comprehensive answer "
            f"({word_count} words), got empty string"
        )
        result_lower = result.lower()
        assert "detailed" in result_lower or "acknowledge" in result_lower, (
            f"Acknowledgment instruction missing expected keywords. Got: {result}"
        )

    @given(answer_text=medium_answer_strategy)
    @settings(max_examples=100)
    def test_medium_answer_produces_empty_instruction(self, answer_text: str) -> None:
        """Medium answers (20 <= word count <= 100) must produce empty string.

        **Validates: Requirements 5.3, 5.4**
        """
        word_count = len(answer_text.split())
        assume(
            word_count >= BRIEF_ANSWER_THRESHOLD
            and word_count <= COMPREHENSIVE_ANSWER_THRESHOLD
        )

        conversation_history = [
            ConversationEntry(role="interviewer", text="Tell me about your experience."),
            ConversationEntry(role="candidate", text=answer_text),
        ]

        result = self.service._get_adaptive_instruction(conversation_history)

        assert result == "", (
            f"Expected empty instruction for medium answer ({word_count} words), "
            f"got: '{result}'"
        )


# --- Property 3: Language instruction is included in all LLM prompts ---
# Validates: Requirements 2.4, 2.5, 2.6, 6.1, 6.2, 6.3, 6.4


class TestLanguageInstructionInAllPrompts:
    """Property 3: Language instruction is included in all LLM prompts.

    **Validates: Requirements 2.4, 2.5, 2.6, 6.1, 6.2, 6.3, 6.4**

    For any combination of (prompt_type ∈ {question_generation, answer_evaluation,
    session_summary}) and (language_preference ∈ {"en", "vi"}), the constructed
    system prompt must contain the corresponding language instruction string for
    the selected language, regardless of the candidate's input language.
    """

    @given(
        language_preference=st.sampled_from(["en", "vi"]),
        prompt_type=st.sampled_from(["question_generation", "answer_evaluation", "session_summary"]),
    )
    @settings(max_examples=100, deadline=None)
    def test_language_instruction_in_all_prompts(
        self, language_preference: str, prompt_type: str
    ) -> None:
        """Property 3: Language instruction is included in all LLM prompts.

        **Validates: Requirements 2.4, 2.5, 2.6, 6.1, 6.2, 6.3, 6.4**

        For each combination of prompt_type and language_preference, calls
        the appropriate _build_*_system_prompt method and verifies the result
        contains the corresponding LANGUAGE_SYSTEM_INSTRUCTIONS[language_preference].
        """
        service = LLMService(llm_client=FakeLLMClient())

        # Evaluation prompts use the evaluation rule (narrative in the session
        # language, quotes verbatim in any language) instead of the
        # conversational "do not use any English" rule (R4-H).
        expected_instruction = (
            LANGUAGE_SYSTEM_INSTRUCTIONS[language_preference]
            if prompt_type == "question_generation"
            else EVALUATION_LANGUAGE_INSTRUCTIONS[language_preference]
        )

        if prompt_type == "question_generation":
            system_prompt = service._build_question_system_prompt(
                language_preference=language_preference,
                interview_phase="structured",
                conversation_history=[],
                cv_data=None,
            )
        elif prompt_type == "answer_evaluation":
            system_prompt = service._build_evaluation_system_prompt(
                language_preference=language_preference,
            )
        elif prompt_type == "session_summary":
            system_prompt = service._build_summary_system_prompt(
                language_preference=language_preference,
            )
        else:
            pytest.fail(f"Unknown prompt_type: {prompt_type}")

        assert expected_instruction in system_prompt, (
            f"Expected language instruction for '{language_preference}' to be present "
            f"in {prompt_type} system prompt.\n"
            f"Expected: {expected_instruction!r}\n"
            f"Got prompt: {system_prompt[:500]!r}"
        )


# --- Property 10: Language validation retry logic is bounded ---
# Validates: Requirements 6.5


@pytest.mark.skip(
    reason=(
        "Superseded by the tool-calling RouteNextTurn contract: LLMService no "
        "longer owns the removed Ollama _call_ollama/_generate_with_language_retry API."
    )
)
class TestLanguageRetryBounds:
    """Property 10: Language validation retry logic is bounded.

    **Validates: Requirements 6.5**

    For any sequence of LLM responses where language validation fails, the retry
    mechanism must:
    (a) retry at most 2 additional times (3 total calls to _call_ollama),
    (b) include an explicit language correction instruction in each retry prompt,
    (c) return the last attempt's response if all retries fail (never loop indefinitely).

    Also tests: when validation passes on a retry attempt, retrying stops immediately.
    """

    def setup_method(self) -> None:
        """Create LLMService instance for testing retry logic."""
        self.service = LLMService(ollama_url="http://localhost:11434", model="test-model")

    @given(
        invalid_responses=st.lists(
            st.text(
                alphabet=st.characters(
                    whitelist_categories=("L",), min_codepoint=97, max_codepoint=122
                ),
                min_size=5,
                max_size=50,
            ),
            min_size=3,
            max_size=5,
        ),
        language=st.sampled_from(["en", "vi"]),
        max_retries=st.just(2),
    )
    @settings(max_examples=100, deadline=None)
    def test_all_retries_fail_bounded_termination(
        self, invalid_responses: list[str], language: str, max_retries: int
    ) -> None:
        """When all responses fail language validation, retries are bounded to max_retries.

        **Validates: Requirements 6.5**

        Mocks _call_ollama to always return text that fails validation.
        Verifies: (a) exactly max_retries + 1 calls total, (b) returns last response.
        """
        call_count = 0
        responses_iter = iter(invalid_responses)

        def mock_call_ollama(system_prompt: str, user_prompt: str, timeout: float) -> str:
            nonlocal call_count
            call_count += 1
            try:
                return next(responses_iter)
            except StopIteration:
                return invalid_responses[-1]

        # Mock _call_ollama
        original_call = self.service._call_ollama
        self.service._call_ollama = mock_call_ollama

        # Mock _validate_language to always return False (always fails)
        original_validate = self.service._validate_language
        self.service._validate_language = lambda text, expected: False

        try:
            result = self.service._generate_with_language_retry(
                system_prompt="Test system prompt",
                user_prompt="Test user prompt",
                language=language,
                timeout=30.0,
                max_retries=max_retries,
            )

            # (a) Total calls must be exactly max_retries + 1 (initial + retries)
            assert call_count == max_retries + 1, (
                f"Expected exactly {max_retries + 1} calls to _call_ollama, "
                f"got {call_count}. Retry must be bounded."
            )

            # (c) Must return a response (never hang or raise)
            assert result is not None, "Must return a response even when all retries fail"
            assert isinstance(result, str), "Response must be a string"

        finally:
            self.service._call_ollama = original_call
            self.service._validate_language = original_validate

    @given(
        invalid_responses=st.lists(
            st.text(
                alphabet=st.characters(
                    whitelist_categories=("L",), min_codepoint=97, max_codepoint=122
                ),
                min_size=5,
                max_size=50,
            ),
            min_size=3,
            max_size=5,
        ),
        language=st.sampled_from(["en", "vi"]),
    )
    @settings(max_examples=100, deadline=None)
    def test_correction_instruction_present_in_retry_prompts(
        self, invalid_responses: list[str], language: str
    ) -> None:
        """Each retry prompt must include the explicit language correction instruction.

        **Validates: Requirements 6.5**

        Captures the system_prompt passed to _call_ollama on retry calls and verifies
        that correction instructions are present.
        """
        language_names = {"vi": "Vietnamese", "en": "English"}
        language_name = language_names[language]

        captured_system_prompts: list[str] = []
        responses_iter = iter(invalid_responses)

        def mock_call_ollama(system_prompt: str, user_prompt: str, timeout: float) -> str:
            captured_system_prompts.append(system_prompt)
            try:
                return next(responses_iter)
            except StopIteration:
                return invalid_responses[-1]

        original_call = self.service._call_ollama
        self.service._call_ollama = mock_call_ollama

        # Always fail validation to force all retries
        original_validate = self.service._validate_language
        self.service._validate_language = lambda text, expected: False

        try:
            self.service._generate_with_language_retry(
                system_prompt="Test system prompt",
                user_prompt="Test user prompt",
                language=language,
                timeout=30.0,
                max_retries=2,
            )

            # Should have 3 calls total (initial + 2 retries)
            assert len(captured_system_prompts) == 3

            # (b) Retry prompts (index 1, 2) must contain correction instruction
            expected_correction = (
                f"Your previous response was not in {language_name}. "
                f"Please respond entirely in {language_name}."
            )
            for i in range(1, len(captured_system_prompts)):
                assert expected_correction in captured_system_prompts[i], (
                    f"Retry attempt {i} is missing the correction instruction.\n"
                    f"Expected: {expected_correction!r}\n"
                    f"Got prompt: {captured_system_prompts[i][:500]!r}"
                )

        finally:
            self.service._call_ollama = original_call
            self.service._validate_language = original_validate

    @given(
        pass_on_attempt=st.integers(min_value=1, max_value=2),
        language=st.sampled_from(["en", "vi"]),
        valid_response=st.text(
            alphabet=st.characters(
                whitelist_categories=("L",), min_codepoint=97, max_codepoint=122
            ),
            min_size=5,
            max_size=50,
        ),
    )
    @settings(max_examples=100, deadline=None)
    def test_stops_retrying_when_validation_passes(
        self, pass_on_attempt: int, language: str, valid_response: str
    ) -> None:
        """When validation passes on retry N, retrying stops immediately.

        **Validates: Requirements 6.5**

        Mocks _call_ollama and _validate_language so validation passes on attempt
        number pass_on_attempt (0-indexed: 0=initial, 1=first retry, 2=second retry).
        Verifies that no further calls are made after the successful one.
        """
        call_count = 0

        def mock_call_ollama(system_prompt: str, user_prompt: str, timeout: float) -> str:
            nonlocal call_count
            call_count += 1
            return valid_response

        # validate_language passes only on the target attempt
        attempt_tracker = {"current": 0}

        def mock_validate(text: str, expected: str) -> bool:
            result = attempt_tracker["current"] == pass_on_attempt
            attempt_tracker["current"] += 1
            return result

        original_call = self.service._call_ollama
        self.service._call_ollama = mock_call_ollama

        original_validate = self.service._validate_language
        self.service._validate_language = mock_validate

        try:
            result = self.service._generate_with_language_retry(
                system_prompt="Test system prompt",
                user_prompt="Test user prompt",
                language=language,
                timeout=30.0,
                max_retries=2,
            )

            # Should stop after pass_on_attempt + 1 calls (0-indexed)
            expected_calls = pass_on_attempt + 1
            assert call_count == expected_calls, (
                f"Expected {expected_calls} calls when validation passes on attempt "
                f"{pass_on_attempt}, but got {call_count}. Retry should stop on success."
            )

            # Must return the valid response
            assert result == valid_response, (
                f"Expected the valid response to be returned, "
                f"got: {result!r}"
            )

        finally:
            self.service._call_ollama = original_call
            self.service._validate_language = original_validate

    @given(
        language=st.sampled_from(["en", "vi"]),
        max_retries=st.integers(min_value=0, max_value=5),
    )
    @settings(max_examples=100, deadline=None)
    def test_never_exceeds_max_retries_parameter(
        self, language: str, max_retries: int
    ) -> None:
        """The number of retry calls never exceeds the max_retries parameter.

        **Validates: Requirements 6.5**

        For any max_retries value, the total calls to _call_ollama is at most
        max_retries + 1 (initial attempt + retries).
        """
        call_count = 0

        def mock_call_ollama(system_prompt: str, user_prompt: str, timeout: float) -> str:
            nonlocal call_count
            call_count += 1
            return "invalid response text"

        original_call = self.service._call_ollama
        self.service._call_ollama = mock_call_ollama

        # Always fail validation
        original_validate = self.service._validate_language
        self.service._validate_language = lambda text, expected: False

        try:
            result = self.service._generate_with_language_retry(
                system_prompt="Test system prompt",
                user_prompt="Test user prompt",
                language=language,
                timeout=30.0,
                max_retries=max_retries,
            )

            # Total calls bounded by max_retries + 1
            assert call_count <= max_retries + 1, (
                f"Expected at most {max_retries + 1} calls, got {call_count}. "
                f"Retry logic is not respecting max_retries={max_retries}."
            )
            assert call_count == max_retries + 1, (
                f"Expected exactly {max_retries + 1} calls when all fail, got {call_count}."
            )

            # Must return something (never hang)
            assert result is not None

        finally:
            self.service._call_ollama = original_call
            self.service._validate_language = original_validate
