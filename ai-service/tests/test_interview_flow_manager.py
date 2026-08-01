"""Unit tests for InterviewFlowManager module.

Tests the core logic of phase determination, transition rules,
prompt context generation, and candidate context compilation.
"""

from __future__ import annotations

import sys
import os

import pytest
from hypothesis import given
from hypothesis import strategies as st
from hypothesis import given, settings
from hypothesis import strategies as st

# Add source path
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from interview.flow_manager import (
    InterviewFlowManager,
    InterviewPhaseState,
    ConversationEntry,
    PHASE_CV_DISCOVERY,
    PHASE_WARM_UP,
    PHASE_STRUCTURED,
    CV_DISCOVERY_MIN_QUESTIONS,
    CV_DISCOVERY_MAX_QUESTIONS,
    WARM_UP_MIN_QUESTIONS,
    WARM_UP_MAX_QUESTIONS,
    MAX_TURN_CHARS_FOR_PROMPT,
)


@pytest.fixture
def manager():
    return InterviewFlowManager()


class TestDeterminePhase:
    """Tests for determine_phase method."""

    def test_returns_cv_discovery_when_has_cv_and_no_questions(self, manager):
        result = manager.determine_phase(
            has_cv=True, questions_asked=0, current_phase="", skip_requested=False
        )
        assert result == PHASE_CV_DISCOVERY

    def test_returns_warm_up_when_no_cv_and_no_questions(self, manager):
        result = manager.determine_phase(
            has_cv=False, questions_asked=0, current_phase="", skip_requested=False
        )
        assert result == PHASE_WARM_UP

    def test_returns_structured_when_cv_discovery_complete(self, manager):
        result = manager.determine_phase(
            has_cv=True,
            questions_asked=4,
            current_phase=PHASE_CV_DISCOVERY,
            skip_requested=False,
        )
        assert result == PHASE_STRUCTURED

    def test_returns_structured_when_warm_up_complete(self, manager):
        result = manager.determine_phase(
            has_cv=False,
            questions_asked=3,
            current_phase=PHASE_WARM_UP,
            skip_requested=False,
        )
        assert result == PHASE_STRUCTURED

    def test_returns_structured_when_skip_requested_in_cv_discovery(self, manager):
        result = manager.determine_phase(
            has_cv=True,
            questions_asked=1,
            current_phase=PHASE_CV_DISCOVERY,
            skip_requested=True,
        )
        assert result == PHASE_STRUCTURED

    def test_stays_in_cv_discovery_when_below_max(self, manager):
        result = manager.determine_phase(
            has_cv=True,
            questions_asked=2,
            current_phase=PHASE_CV_DISCOVERY,
            skip_requested=False,
        )
        assert result == PHASE_CV_DISCOVERY

    def test_stays_in_warm_up_when_below_max(self, manager):
        result = manager.determine_phase(
            has_cv=False,
            questions_asked=2,
            current_phase=PHASE_WARM_UP,
            skip_requested=False,
        )
        assert result == PHASE_WARM_UP


class TestShouldTransition:
    """Tests for should_transition method."""

    def test_cv_discovery_false_below_min(self, manager):
        assert manager.should_transition(PHASE_CV_DISCOVERY, 0) is False
        assert manager.should_transition(PHASE_CV_DISCOVERY, 1) is False

    def test_cv_discovery_true_at_max(self, manager):
        assert manager.should_transition(PHASE_CV_DISCOVERY, 4) is True
        assert manager.should_transition(PHASE_CV_DISCOVERY, 5) is True

    def test_cv_discovery_true_when_skip_requested(self, manager):
        assert manager.should_transition(PHASE_CV_DISCOVERY, 0, skip_requested=True) is True
        assert manager.should_transition(PHASE_CV_DISCOVERY, 1, skip_requested=True) is True

    def test_cv_discovery_between_min_and_max_no_skip(self, manager):
        # Between min (2) and max (4), no skip -> False
        assert manager.should_transition(PHASE_CV_DISCOVERY, 2) is False
        assert manager.should_transition(PHASE_CV_DISCOVERY, 3) is False

    def test_warm_up_false_below_min(self, manager):
        assert manager.should_transition(PHASE_WARM_UP, 0) is False
        assert manager.should_transition(PHASE_WARM_UP, 1) is False

    def test_warm_up_true_at_max(self, manager):
        assert manager.should_transition(PHASE_WARM_UP, 3) is True
        assert manager.should_transition(PHASE_WARM_UP, 4) is True

    def test_structured_never_transitions(self, manager):
        assert manager.should_transition(PHASE_STRUCTURED, 0) is False
        assert manager.should_transition(PHASE_STRUCTURED, 10) is False


class TestGetPhasePromptContext:
    """Tests for get_phase_prompt_context method."""

    def test_cv_discovery_includes_cv_and_history(self, manager):
        cv_data = {"skills": ["Python", "Java"], "experience": ["Senior Developer at ACME"]}
        history = [
            ConversationEntry(role="interviewer", text="Tell me about your Python experience."),
            ConversationEntry(role="candidate", text="I have 5 years of Python experience."),
        ]
        result = manager.get_phase_prompt_context(PHASE_CV_DISCOVERY, cv_data, history, "en")

        assert "CV Discovery" in result
        assert "Python" in result
        assert "Java" in result
        assert "5 years" in result
        assert "en" in result

    def test_warm_up_includes_history_and_background_instructions(self, manager):
        history = [
            ConversationEntry(role="interviewer", text="Tell me about your background."),
            ConversationEntry(role="candidate", text="I worked at a startup."),
        ]
        result = manager.get_phase_prompt_context(PHASE_WARM_UP, None, history, "vi")

        assert "Warm-Up" in result
        assert "open-ended" in result
        assert "background" in result
        assert "startup" in result
        assert "vi" in result

    def test_structured_includes_candidate_context(self, manager):
        history = [
            ConversationEntry(role="interviewer", text="What are your skills?"),
            ConversationEntry(role="candidate", text="I know React and Node.js."),
        ]
        result = manager.get_phase_prompt_context(PHASE_STRUCTURED, None, history, "en")

        assert "Structured" in result
        assert "React and Node.js" in result

    def test_cv_discovery_with_no_cv_data(self, manager):
        result = manager.get_phase_prompt_context(PHASE_CV_DISCOVERY, None, [], "en")
        assert "No CV data available" in result

    def test_empty_conversation_history(self, manager):
        result = manager.get_phase_prompt_context(PHASE_WARM_UP, None, [], "en")
        assert "No conversation history yet" in result


class TestCompileCandidateContext:
    """Tests for compile_candidate_context method."""

    def test_extracts_candidate_responses(self, manager):
        history = [
            ConversationEntry(role="interviewer", text="What is your background?"),
            ConversationEntry(role="candidate", text="I am a software engineer."),
            ConversationEntry(role="interviewer", text="What technologies do you use?"),
            ConversationEntry(role="candidate", text="Python and TypeScript."),
        ]
        result = manager.compile_candidate_context(history)

        assert "experiences" in result
        assert "I am a software engineer." in result["experiences"]
        assert "Python and TypeScript." in result["experiences"]

    def test_tracks_topics_discussed(self, manager):
        history = [
            ConversationEntry(role="interviewer", text="What is your background?"),
            ConversationEntry(role="candidate", text="I am a developer."),
        ]
        result = manager.compile_candidate_context(history)

        assert "topics_discussed" in result
        assert "What is your background?" in result["topics_discussed"]

    def test_empty_history_returns_empty_dict(self, manager):
        result = manager.compile_candidate_context([])
        assert result == {}

    def test_ignores_empty_text_entries(self, manager):
        history = [
            ConversationEntry(role="candidate", text=""),
            ConversationEntry(role="candidate", text="   "),
        ]
        result = manager.compile_candidate_context(history)
        assert result == {}

    def test_non_empty_history_returns_non_empty_dict(self, manager):
        history = [
            ConversationEntry(role="candidate", text="I have experience with ML."),
        ]
        result = manager.compile_candidate_context(history)
        assert len(result) > 0


class TestInterviewPhaseState:
    """Tests for InterviewPhaseState dataclass."""

    def test_default_values(self):
        state = InterviewPhaseState()
        assert state.phase == PHASE_STRUCTURED
        assert state.questions_asked == 0
        assert state.min_questions == 0
        assert state.max_questions == 0
        assert state.candidate_context == {}
        assert state.conversation_history == []

    def test_custom_values(self):
        history = [ConversationEntry(role="candidate", text="Hello")]
        state = InterviewPhaseState(
            phase=PHASE_CV_DISCOVERY,
            questions_asked=2,
            min_questions=2,
            max_questions=4,
            candidate_context={"skills": ["Python"]},
            conversation_history=history,
        )
        assert state.phase == PHASE_CV_DISCOVERY
        assert state.questions_asked == 2
        assert state.min_questions == 2
        assert state.max_questions == 4
        assert state.candidate_context == {"skills": ["Python"]}
        assert len(state.conversation_history) == 1


class TestConversationEntry:
    """Tests for ConversationEntry dataclass."""

    def test_creation(self):
        entry = ConversationEntry(role="candidate", text="Hello world")
        assert entry.role == "candidate"
        assert entry.text == "Hello world"


# --- Property-Based Tests ---


# Strategies for generating test data
phase_strategy = st.sampled_from([PHASE_CV_DISCOVERY, PHASE_WARM_UP, PHASE_STRUCTURED])
language_strategy = st.sampled_from(["en", "vi"])

conversation_entry_strategy = st.builds(
    ConversationEntry,
    role=st.sampled_from(["interviewer", "candidate"]),
    text=st.text(min_size=1, max_size=100, alphabet=st.characters(whitelist_categories=("L", "N", "P", "Z"))),
)

non_empty_conversation_history_strategy = st.lists(
    conversation_entry_strategy, min_size=1, max_size=10
)

cv_data_strategy = st.one_of(
    st.none(),
    st.fixed_dictionaries(
        {
            "skills": st.lists(st.text(min_size=1, max_size=30, alphabet=st.characters(whitelist_categories=("L",))), min_size=1, max_size=5),
            "experience": st.lists(st.text(min_size=1, max_size=50, alphabet=st.characters(whitelist_categories=("L", "N", "P", "Z"))), min_size=1, max_size=3),
        }
    ),
)


class TestPropertyPhaseAppropriateContext:
    """Property 7: Phase-appropriate context is included in prompts.

    **Validates: Requirements 3.2, 3.4, 4.2, 4.4, 4.6, 5.1**

    For any question generation request with a non-empty conversation history:
    (a) in cv_discovery phase, the prompt must include CV content and conversation history;
    (b) in warm_up phase, the prompt must include conversation history and open-ended background instructions;
    (c) in structured phase, the prompt must include the compiled candidate context.
    The language parameter must appear in the result.
    """

    @given(
        cv_data=st.fixed_dictionaries(
            {
                "skills": st.lists(st.text(min_size=1, max_size=30, alphabet=st.characters(whitelist_categories=("L",))), min_size=1, max_size=5),
                "experience": st.lists(st.text(min_size=1, max_size=50, alphabet=st.characters(whitelist_categories=("L", "N", "P", "Z"))), min_size=1, max_size=3),
            }
        ),
        conversation_history=non_empty_conversation_history_strategy,
        language=language_strategy,
    )
    @settings(max_examples=100)
    def test_cv_discovery_includes_cv_and_history(self, cv_data, conversation_history, language):
        """In cv_discovery phase with non-None cv_data, result contains CV-related info and history."""
        manager = InterviewFlowManager()
        result = manager.get_phase_prompt_context(
            PHASE_CV_DISCOVERY, cv_data, conversation_history, language
        )

        # Must include phase indicator
        assert "CV Discovery" in result
        # Must include conversation history (at least one entry's text should appear)
        history_texts = [e.text for e in conversation_history]
        assert any(text in result for text in history_texts)
        # Must include language parameter
        assert language in result

    @given(
        conversation_history=non_empty_conversation_history_strategy,
        language=language_strategy,
    )
    @settings(max_examples=100)
    def test_warm_up_includes_background_instructions_and_history(self, conversation_history, language):
        """In warm_up phase, result contains warm-up related keywords and history."""
        manager = InterviewFlowManager()
        result = manager.get_phase_prompt_context(
            PHASE_WARM_UP, None, conversation_history, language
        )

        # Must include phase indicator
        assert "Warm-Up" in result
        # Must include open-ended background instructions
        assert "open-ended" in result
        assert "background" in result
        # Must include conversation history text
        history_texts = [e.text for e in conversation_history]
        assert any(text in result for text in history_texts)
        # Must include language parameter
        assert language in result

    @given(
        conversation_history=st.lists(
            st.builds(
                ConversationEntry,
                role=st.sampled_from(["interviewer", "candidate"]),
                text=st.text(min_size=1, max_size=100, alphabet=st.characters(whitelist_categories=("L", "N", "P", "Z"))),
            ),
            min_size=1,
            max_size=10,
        ).filter(lambda h: any(e.role == "candidate" and e.text.strip() for e in h)),
        language=language_strategy,
    )
    @settings(max_examples=100)
    def test_structured_includes_candidate_context(self, conversation_history, language):
        """In structured phase, result contains compiled candidate context keywords."""
        manager = InterviewFlowManager()
        result = manager.get_phase_prompt_context(
            PHASE_STRUCTURED, None, conversation_history, language
        )

        # Must include phase indicator
        assert "Structured" in result
        # Must include candidate context (candidate responses should appear)
        candidate_texts = [e.text.strip() for e in conversation_history if e.role == "candidate" and e.text.strip()]
        assert any(text in result for text in candidate_texts)
        # Must include language parameter
        assert language in result

    @given(
        phase=phase_strategy,
        cv_data=cv_data_strategy,
        conversation_history=non_empty_conversation_history_strategy,
        language=language_strategy,
    )
    @settings(max_examples=100)
    def test_language_parameter_always_in_result(self, phase, cv_data, conversation_history, language):
        """The language parameter always appears in the prompt context result."""
        manager = InterviewFlowManager()
        result = manager.get_phase_prompt_context(
            phase, cv_data, conversation_history, language
        )

        assert language in result


class TestPhaseDeterminationProperty:
    """Property-based test for phase determination consistency with CV presence.

    **Validates: Requirements 3.1, 4.1**

    Property 4: Phase determination is consistent with CV presence.
    For any session start state, determine_phase must return "cv_discovery"
    when has_cv=True and "warm_up" when has_cv=False, given that
    questions_asked=0 and skip_requested=False.
    """

    @given(has_cv=st.booleans())
    @settings(max_examples=100)
    def test_phase_determination_by_cv_presence(self, has_cv: bool):
        """Property 4: Phase determination is consistent with CV presence.

        **Validates: Requirements 3.1, 4.1**
        """
        manager = InterviewFlowManager()
        result = manager.determine_phase(
            has_cv=has_cv,
            questions_asked=0,
            current_phase="",
            skip_requested=False,
        )
        if has_cv:
            assert result == PHASE_CV_DISCOVERY, (
                f"Expected '{PHASE_CV_DISCOVERY}' when has_cv=True, got '{result}'"
            )
        else:
            assert result == PHASE_WARM_UP, (
                f"Expected '{PHASE_WARM_UP}' when has_cv=False, got '{result}'"
            )



class TestCVDiscoveryPhaseBoundsProperty:
    """Property 5: CV Discovery phase respects question count bounds.

    **Validates: Requirements 3.3, 3.5, 3.6**

    For any CV Discovery phase state: should_transition must return False when
    questions_asked < 2, must return True when questions_asked >= 4, and must
    return True when skip_requested=True regardless of question count.
    """

    @given(
        questions_asked=st.integers(min_value=0, max_value=10),
        skip_requested=st.booleans(),
    )
    def test_cv_discovery_phase_bounds(self, questions_asked: int, skip_requested: bool) -> None:
        """Property 5: CV Discovery phase respects question count bounds.

        **Validates: Requirements 3.3, 3.5, 3.6**
        """
        manager = InterviewFlowManager()
        result = manager.should_transition(PHASE_CV_DISCOVERY, questions_asked, skip_requested)

        if skip_requested:
            assert result is True, (
                f"should_transition must return True when skip_requested=True, "
                f"got False with questions_asked={questions_asked}"
            )
        elif questions_asked < CV_DISCOVERY_MIN_QUESTIONS:
            assert result is False, (
                f"should_transition must return False when questions_asked={questions_asked} "
                f"< CV_DISCOVERY_MIN_QUESTIONS={CV_DISCOVERY_MIN_QUESTIONS}"
            )
        elif questions_asked >= CV_DISCOVERY_MAX_QUESTIONS:
            assert result is True, (
                f"should_transition must return True when questions_asked={questions_asked} "
                f">= CV_DISCOVERY_MAX_QUESTIONS={CV_DISCOVERY_MAX_QUESTIONS}"
            )


class TestWarmUpPhaseBoundsProperty:
    """Property 6: Warm-Up phase respects question count bounds.

    **Validates: Requirements 4.3**

    For any Warm-Up phase state: should_transition must return False when
    questions_asked < 2 and must return True when questions_asked >= 3.
    """

    @given(questions_asked=st.integers(min_value=0, max_value=10))
    def test_warmup_phase_bounds(self, questions_asked: int) -> None:
        """Warm-Up phase respects question count bounds.

        **Validates: Requirements 4.3**
        """
        manager = InterviewFlowManager()
        result = manager.should_transition(PHASE_WARM_UP, questions_asked)

        if questions_asked < WARM_UP_MIN_QUESTIONS:
            assert result is False, (
                f"should_transition must return False when questions_asked={questions_asked} "
                f"< WARM_UP_MIN_QUESTIONS={WARM_UP_MIN_QUESTIONS}"
            )
        elif questions_asked >= WARM_UP_MAX_QUESTIONS:
            assert result is True, (
                f"should_transition must return True when questions_asked={questions_asked} "
                f">= WARM_UP_MAX_QUESTIONS={WARM_UP_MAX_QUESTIONS}"
            )


class TestCandidateContextCompilationProperty:
    """Property-based test for candidate context compilation.

    **Validates: Requirements 4.5**
    """

    @given(
        history=st.lists(
            st.builds(
                ConversationEntry,
                role=st.sampled_from(["interviewer", "candidate"]),
                text=st.text(min_size=1),
            ),
            min_size=1,
        ).filter(lambda h: any(e.role == "candidate" and e.text.strip() for e in h))
    )
    @settings(max_examples=100)
    def test_candidate_context_compilation(self, history):
        """Property 8: Candidate context compilation produces structured output.

        For any non-empty conversation history (at least one candidate response
        with non-blank text), compile_candidate_context must produce a non-empty
        dictionary containing structured candidate information.

        **Validates: Requirements 4.5**
        """
        manager = InterviewFlowManager()
        result = manager.compile_candidate_context(history)

        # Must return a non-empty dict
        assert isinstance(result, dict)
        assert len(result) > 0


class TestDialoguePairing:
    """Structured-phase context must preserve which answer answered which question."""

    def test_exchanges_pair_question_with_answer(self, manager):
        history = [
            ConversationEntry(role="interviewer", text="How do you cache reads?"),
            ConversationEntry(role="candidate", text="I use Redis with a TTL."),
            ConversationEntry(role="interviewer", text="How do you invalidate it?"),
            ConversationEntry(role="candidate", text="Write-through on update."),
        ]
        result = manager.get_phase_prompt_context(
            PHASE_STRUCTURED, None, history, "en"
        )

        redis_pos = result.index("I use Redis with a TTL.")
        invalidate_pos = result.index("How do you invalidate it?")
        write_through_pos = result.index("Write-through on update.")

        # Ordering must be preserved: answer 1 before question 2 before answer 2.
        assert redis_pos < invalidate_pos < write_through_pos
        assert "Exchange 1:" in result
        assert "Exchange 2:" in result

    def test_last_candidate_answer_is_highlighted(self, manager):
        history = [
            ConversationEntry(role="interviewer", text="Tell me about testing."),
            ConversationEntry(role="candidate", text="I wrote property tests."),
        ]
        result = manager.get_phase_prompt_context(
            PHASE_STRUCTURED, None, history, "en"
        )
        assert "Most recent candidate answer:" in result
        assert result.count("I wrote property tests.") >= 2

    def test_consecutive_interviewer_turns_share_one_exchange(self, manager):
        history = [
            ConversationEntry(role="interviewer", text="Describe a hard bug."),
            ConversationEntry(role="interviewer", text="Take your time."),
            ConversationEntry(role="candidate", text="A memory leak in Node."),
        ]
        result = manager.get_phase_prompt_context(
            PHASE_STRUCTURED, None, history, "en"
        )
        assert "Exchange 1:" in result
        assert "Exchange 2:" not in result

    def test_structured_with_no_history(self, manager):
        result = manager.get_phase_prompt_context(PHASE_STRUCTURED, None, [], "en")
        assert "No conversation history yet" in result
        assert "(none yet)" in result

    def test_long_turn_is_clipped(self, manager):
        long_answer = "x" * (MAX_TURN_CHARS_FOR_PROMPT + 500)
        history = [
            ConversationEntry(role="interviewer", text="Explain your architecture."),
            ConversationEntry(role="candidate", text=long_answer),
        ]
        result = manager.get_phase_prompt_context(
            PHASE_STRUCTURED, None, history, "en"
        )
        assert long_answer not in result
        assert "…" in result
