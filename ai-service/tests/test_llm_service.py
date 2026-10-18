"""Unit tests for LLMService.

Doubles live at the LLMClient seam (see tests/fakes.py), not at the HTTP
transport. The previous version of this file patched httpx on
``LLMService._client``; when the service moved from Ollama to Groq/OpenAI the
patch target disappeared and ~37 tests in this file broke silently.

Validates Requirements: 4.5, 4.8, 14.1, 14.2, 14.3, 14.4
"""

import sys
from pathlib import Path

import pytest

# Add src path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.groq_client import GroqLLMClientError  # noqa: E402
from interview.llm_service import (  # noqa: E402
    LLMService,
    LLMServiceError,
    QUESTION_GENERATION_SYSTEM_PROMPT,
    ANSWER_EVALUATION_SYSTEM_PROMPT,
    LANGUAGE_SYSTEM_INSTRUCTIONS,
    CONVERSATIONAL_STYLE_INSTRUCTION,
)

# Need to import generated protobufs
import generated_imports  # noqa: F401,E402
import ai_service_pb2 as pb2  # noqa: E402

from tests.fakes import FakeLLMClient  # noqa: E402
from interview.evaluation.session_prompts import EVALUATION_LANGUAGE_INSTRUCTIONS  # noqa: E402


# --- Sample LLM Responses ---
#
# generate_json() returns a parsed dict, so these are dicts rather than the
# JSON strings the old Ollama-era helper produced.

SAMPLE_QUESTION_RESPONSE = {
    "question_text": (
        "What challenges did you face when designing a microservices "
        "architecture?"
    ),
    "topic": "system design",
    "difficulty_level": "medium",
}

SAMPLE_EVALUATION_RESPONSE = {
    "score": 7.5,
    "strengths": [
        "Demonstrated clear understanding of microservices patterns",
        "Provided specific example from past experience",
    ],
    "weaknesses": [
        "Did not address scalability concerns",
        "Missing discussion of trade-offs",
    ],
    "improvement_suggestions": [
        "Include specific metrics about system performance",
        "Discuss how you handled failure scenarios",
    ],
    "follow_up_suggestion": (
        "How did you handle data consistency between your microservices?"
    ),
    "answer_summary": (
        "Candidate explained microservices with a concrete past project example."
    ),
    "expected_answer_fit": "partial_match",
    "semantic_match": {
        "matched_concepts": ["microservices", "past experience"],
        "missing_concepts": ["scalability", "trade-offs"],
        "hr_notes": "Solid practical experience; probe scalability next.",
    },
}

SAMPLE_SUMMARY_RESPONSE = {
    "overall_score": 7.2,
    "performance_rating": "good",
    "summary_text": (
        "The candidate demonstrated solid technical knowledge with good "
        "communication skills. Areas for growth include system design depth "
        "and scalability discussions."
    ),
    "strengths": [
        "Strong communication skills",
        "Relevant practical experience",
        "Good problem-solving approach",
    ],
    "areas_for_improvement": [
        "Deeper system design knowledge",
        "More focus on scalability",
    ],
    "recommendations": [
        "Study distributed systems patterns",
        "Practice system design interviews",
    ],
}


# Critic verdicts consumed by eval_loop (it reads "pass" and "notes").
CRITIC_PASS = {"pass": True, "notes": ""}
CRITIC_FAIL = {"pass": False, "notes": "too lenient vs rubric"}


# --- Fixtures ---


@pytest.fixture
def fake():
    """Bare fake client; tests set .default or .queue() as needed."""
    return FakeLLMClient()


@pytest.fixture
def service(fake):
    """LLMService wired to the fake client — never touches the network."""
    svc = LLMService(llm_client=fake)
    yield svc
    svc.shutdown()


@pytest.fixture
def question_request():
    return pb2.QuestionRequest(
        session_id="session-123",
        job_description_text=(
            "Senior Backend Engineer at TechCorp. "
            "Requirements: Python, microservices, AWS."
        ),
        competencies=["system design", "backend development", "cloud architecture"],
        cv_data=pb2.CVData(
            skills=["Python", "Go", "AWS", "Docker"],
            experience=[
                "5 years at StartupX building microservices",
                "3 years at BigCo on distributed systems",
            ],
            education=["MSc Computer Science"],
            raw_text="Full CV text here...",
        ),
        question_index=0,
    )


@pytest.fixture
def evaluation_request():
    return pb2.EvaluationRequest(
        question_id="q-456",
        session_id="session-123",
        question_text="Describe your experience with microservices architecture.",
        answer_text=(
            "I built a microservices system at my previous company using Python "
            "and Kubernetes. We had 12 services communicating via gRPC and Kafka."
        ),
        job_description_text=(
            "Senior Backend Engineer. Requirements: microservices, "
            "distributed systems."
        ),
        competencies=["system design", "backend development"],
    )


@pytest.fixture
def summary_request():
    return pb2.SessionSummaryRequest(
        session_id="session-123",
        questions_and_answers=[
            pb2.QuestionAndAnswer(
                question_id="q-1",
                question_text="Tell me about your microservices experience.",
                answer_text=(
                    "I built a 12-service architecture using Python and Kubernetes."
                ),
                score=7.5,
            ),
            pb2.QuestionAndAnswer(
                question_id="q-2",
                question_text="How do you handle distributed system failures?",
                answer_text=(
                    "I use circuit breakers, retries with backoff, and graceful "
                    "degradation."
                ),
                score=8.0,
            ),
        ],
    )


def _summary_request_with_scores(*scores: float) -> pb2.SessionSummaryRequest:
    return pb2.SessionSummaryRequest(
        session_id="session-123",
        questions_and_answers=[
            pb2.QuestionAndAnswer(
                question_id=f"q-{i}", question_text=f"Q{i}", answer_text=f"A{i}", score=score
            )
            for i, score in enumerate(scores, 1)
        ],
    )


# --- Initialization Tests ---


class TestLLMServiceInit:
    """Constructor now takes an injected LLMClient instead of an Ollama URL."""

    def test_injected_client_is_used(self, fake):
        service = LLMService(llm_client=fake)
        assert service._llm_client is fake

    def test_shutdown_closes_injected_client(self, fake):
        service = LLMService(llm_client=fake)
        assert fake.closed is False
        service.shutdown()
        assert fake.closed is True

    def test_injected_client_prevents_real_client_construction(self, fake):
        """A provided client must never be replaced by a network-backed one."""
        service = LLMService(llm_client=fake)
        assert not hasattr(service._llm_client, "_build_model_chain")


# --- Question Generation Tests ---


class TestGenerateQuestion:
    """Test the generate_question() method."""

    def test_successful_question_generation(self, service, fake, question_request):
        fake.default = SAMPLE_QUESTION_RESPONSE
        result = service.generate_question(question_request)

        assert isinstance(result, pb2.QuestionResponse)
        assert result.question_id  # Should be a non-empty UUID
        assert "microservices" in result.question_text
        assert result.topic == "system design"
        assert result.difficulty_level == "medium"

    def test_question_prompt_composition(self, service, fake, question_request):
        """System prompt layers language + style + base; user prompt carries JD/CV."""
        fake.default = SAMPLE_QUESTION_RESPONSE
        service.generate_question(question_request)

        call = fake.last_call
        assert QUESTION_GENERATION_SYSTEM_PROMPT in call.system_prompt
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["en"] in call.system_prompt
        assert CONVERSATIONAL_STYLE_INSTRUCTION in call.system_prompt
        assert "TechCorp" in call.user_prompt
        assert "Python" in call.user_prompt

    def test_question_generation_client_error_raises_service_error(
        self, service, fake, question_request
    ):
        fake.queue(GroqLLMClientError("Groq API timeout"))
        with pytest.raises(LLMServiceError, match="Question generation failed"):
            service.generate_question(question_request)

    def test_question_generation_error_includes_session_id(
        self, service, fake, question_request
    ):
        fake.queue(GroqLLMClientError("Groq API timeout"))
        with pytest.raises(LLMServiceError) as exc_info:
            service.generate_question(question_request)

        assert exc_info.value.session_id == "session-123"
        assert exc_info.value.operation == "generate_question"

    def test_question_generation_with_empty_cv_data(self, service, fake):
        request = pb2.QuestionRequest(
            session_id="session-empty",
            job_description_text="Software Engineer position.",
            competencies=[],
            cv_data=pb2.CVData(),
            question_index=0,
        )
        fake.default = SAMPLE_QUESTION_RESPONSE
        result = service.generate_question(request)

        assert result.question_text  # Should still produce a valid response

    def test_question_generation_falls_back_on_missing_field(
        self, service, fake, question_request
    ):
        """A response without question_text must still yield usable output."""
        fake.default = {"topic": "general", "difficulty_level": "medium"}
        result = service.generate_question(question_request)

        assert result.question_text.strip()


# --- Answer Evaluation Tests ---


class TestEvaluateAnswer:
    """Test the evaluate_answer() method."""

    def test_successful_evaluation(self, service, fake, evaluation_request):
        fake.default = SAMPLE_EVALUATION_RESPONSE
        result = service.evaluate_answer(evaluation_request)

        assert isinstance(result, pb2.EvaluationResponse)
        assert result.score == 7.5
        assert len(result.strengths) == 2
        assert len(result.weaknesses) == 2
        assert len(result.improvement_suggestions) == 2
        assert "data consistency" in result.follow_up_suggestion
        assert "microservices" in result.answer_summary
        assert result.expected_answer_fit == "partial_match"
        assert "microservices" in result.semantic_match.matched_concepts
        assert "scalability" in result.semantic_match.missing_concepts
        assert "scalability" in result.semantic_match.hr_notes

    def test_evaluation_maps_legacy_semantic_notes(
        self, service, fake, evaluation_request
    ):
        """Legacy semantic_match.notes is accepted as hr_notes."""
        fake.default = {
            "score": 6.0,
            "strengths": ["ok"],
            "weaknesses": ["thin"],
            "improvement_suggestions": ["add detail"],
            "follow_up_suggestion": "More?",
            "answer_summary": "Brief answer.",
            "expected_answer_fit": "weak_match",
            "semantic_match": {
                "matched_concepts": ["basics"],
                "missing_concepts": ["depth"],
                "notes": "Legacy notes field.",
            },
        }
        result = service.evaluate_answer(evaluation_request)

        assert result.semantic_match.hr_notes == "Legacy notes field."
        assert result.expected_answer_fit == "weak_match"

    def test_evaluation_score_clamped_high(self, service, fake, evaluation_request):
        fake.default = {
            "score": 15.0,
            "strengths": ["Great"],
            "weaknesses": ["Minor issue"],
            "improvement_suggestions": ["Keep going"],
            "follow_up_suggestion": "Tell me more.",
        }
        result = service.evaluate_answer(evaluation_request)
        assert result.score == 10.0

    def test_evaluation_score_clamped_low(self, service, fake, evaluation_request):
        fake.default = {
            "score": -2.0,
            "strengths": ["Tried"],
            "weaknesses": ["Major gaps"],
            "improvement_suggestions": ["Study more"],
            "follow_up_suggestion": "Start from basics.",
        }
        result = service.evaluate_answer(evaluation_request)
        assert result.score == 0.0

    def test_evaluation_ensures_non_empty_lists(
        self, service, fake, evaluation_request
    ):
        fake.default = {
            "score": 5.0,
            "strengths": [],
            "weaknesses": [],
            "improvement_suggestions": [],
            "follow_up_suggestion": "",
        }
        result = service.evaluate_answer(evaluation_request)

        assert len(result.strengths) >= 1
        assert len(result.weaknesses) >= 1
        assert len(result.improvement_suggestions) >= 1

    def test_evaluation_prompt_composition(self, service, fake, evaluation_request):
        """calls[0] is the draft; a second critic call follows (see below)."""
        fake.default = SAMPLE_EVALUATION_RESPONSE
        service.evaluate_answer(evaluation_request)

        call = fake.calls[0]
        assert ANSWER_EVALUATION_SYSTEM_PROMPT in call.system_prompt
        assert EVALUATION_LANGUAGE_INSTRUCTIONS["en"] in call.system_prompt
        assert "microservices architecture" in call.user_prompt
        assert "12 services" in call.user_prompt

    def test_evaluation_runs_critic_pass(self, service, fake, evaluation_request):
        """Each evaluation costs two LLM calls: draft, then a strict HR critic.

        Queue precisely — a shared `default` would feed the draft payload to
        the critic too, which has no "pass" field, sending the loop into a
        revise round (4 calls) and hiding the real cost.
        """
        fake.queue(SAMPLE_EVALUATION_RESPONSE, CRITIC_PASS)
        service.evaluate_answer(evaluation_request)

        assert fake.call_count == 2
        assert "critic" in fake.calls[1].system_prompt.lower()

    def test_evaluation_revises_when_critic_fails(
        self, service, fake, evaluation_request
    ):
        """A failing critic triggers one revise round, then re-critique."""
        fake.queue(
            SAMPLE_EVALUATION_RESPONSE,
            CRITIC_FAIL,
            SAMPLE_EVALUATION_RESPONSE,
            CRITIC_PASS,
        )
        result = service.evaluate_answer(evaluation_request)

        assert fake.call_count == 4
        assert result.score == 7.5

    def test_evaluation_client_error_raises_service_error(
        self, service, fake, evaluation_request
    ):
        fake.queue(GroqLLMClientError("Groq API timeout"))
        with pytest.raises(LLMServiceError, match="Answer evaluation failed"):
            service.evaluate_answer(evaluation_request)

    def test_evaluation_error_includes_metadata(
        self, service, fake, evaluation_request
    ):
        fake.queue(GroqLLMClientError("Groq API timeout"))
        with pytest.raises(LLMServiceError) as exc_info:
            service.evaluate_answer(evaluation_request)

        assert exc_info.value.session_id == "session-123"
        assert exc_info.value.operation == "evaluate_answer"

    def test_evaluation_handles_invalid_score_type(
        self, service, fake, evaluation_request
    ):
        fake.default = {
            "score": "high",
            "strengths": ["Good effort"],
            "weaknesses": ["Needs work"],
            "improvement_suggestions": ["Practice more"],
            "follow_up_suggestion": "Next question.",
        }
        result = service.evaluate_answer(evaluation_request)

        # Should fallback to 5.0
        assert result.score == 5.0


# --- Session Summary Tests ---


class TestGenerateSessionSummary:
    """Test the generate_session_summary() method."""

    def test_successful_summary_generation(self, service, fake, summary_request):
        fake.default = SAMPLE_SUMMARY_RESPONSE
        result = service.generate_session_summary(summary_request)

        assert isinstance(result, pb2.SessionSummaryResponse)
        assert result.session_id == "session-123"
        # R4-H: mean of the question scores (7.5, 8.0), not the model's 7.2,
        # rounded half-up to the one decimal the report stores.
        assert abs(result.overall_score - 7.8) < 0.01
        assert result.performance_rating == "good"
        assert "solid technical knowledge" in result.summary_text
        assert len(result.strengths) == 3
        assert len(result.areas_for_improvement) == 2
        assert len(result.recommendations) == 2
        assert "7.8/10 (good)" in fake.calls[0].user_prompt

    def test_summary_ignores_model_overall(self, service, fake, summary_request):
        fake.default = {
            "overall_score": 12.0,
            "performance_rating": "excellent",
            "summary_text": "Outstanding performance.",
            "strengths": ["Exceptional"],
            "areas_for_improvement": ["Minor areas"],
            "recommendations": ["Keep it up"],
        }
        result = service.generate_session_summary(summary_request)
        assert abs(result.overall_score - 7.8) < 0.01
        assert result.performance_rating == "good"

    def test_summary_question_scores_are_clamped(self, service, fake):
        fake.default = {"overall_score": 1.0, "summary_text": "x"}
        request = _summary_request_with_scores(12.0, 9.0)
        result = service.generate_session_summary(request)
        assert abs(result.overall_score - 9.5) < 0.01
        assert result.performance_rating == "excellent"

    @pytest.mark.parametrize(
        "score,expected_rating",
        [
            (9.0, "excellent"),
            (7.5, "good"),
            (5.5, "average"),
            (4.0, "needs improvement"),
            (2.0, "poor"),
            (0.0, "poor"),
        ],
    )
    def test_summary_rating_thresholds(self, service, fake, score, expected_rating):
        fake.default = {
            "overall_score": 5.0,
            "performance_rating": "wrong",
            "summary_text": "Session text.",
            "strengths": ["S1"],
            "areas_for_improvement": ["A1"],
            "recommendations": ["R1"],
        }
        result = service.generate_session_summary(_summary_request_with_scores(score))
        assert result.overall_score == score
        assert result.performance_rating == expected_rating, (
            f"Score {score} should map to '{expected_rating}', "
            f"got '{result.performance_rating}'"
        )

    def test_summary_ensures_non_empty_lists(self, service, fake, summary_request):
        fake.default = {
            "overall_score": 5.0,
            "performance_rating": "average",
            "summary_text": "Average session.",
            "strengths": [],
            "areas_for_improvement": [],
            "recommendations": [],
        }
        result = service.generate_session_summary(summary_request)

        assert len(result.strengths) >= 1
        assert len(result.areas_for_improvement) >= 1
        assert len(result.recommendations) >= 1

    def test_summary_client_error_raises_service_error(
        self, service, fake, summary_request
    ):
        fake.queue(GroqLLMClientError("Groq API timeout"))
        with pytest.raises(
            LLMServiceError, match="Session summary generation failed"
        ):
            service.generate_session_summary(summary_request)

    def test_summary_with_empty_qa_pairs(self, service, fake):
        request = pb2.SessionSummaryRequest(
            session_id="session-empty",
            questions_and_answers=[],
        )
        fake.default = SAMPLE_SUMMARY_RESPONSE
        result = service.generate_session_summary(request)

        assert result.session_id == "session-empty"
        # No scored question: 0 / poor, never the model's invented 7.2.
        assert result.overall_score == 0.0
        assert result.performance_rating == "poor"

    def test_summary_unanswered_questions_count_as_zero(self, service, fake):
        # The workflow sends unanswered main questions as 0-score entries, so
        # the denominator is every asked question (same as the holistic pass).
        fake.default = SAMPLE_SUMMARY_RESPONSE
        result = service.generate_session_summary(_summary_request_with_scores(8.0, 7.0, 0.0))
        assert result.overall_score == pytest.approx(5.0)
        assert result.performance_rating == "average"

    def test_summary_rounds_before_rating(self, service, fake):
        fake.default = SAMPLE_SUMMARY_RESPONSE
        # mean 4.95 -> shown 5.0 -> "average", not "needs improvement".
        result = service.generate_session_summary(_summary_request_with_scores(4.9, 5.0))
        assert result.overall_score == pytest.approx(5.0)
        assert result.performance_rating == "average"

    def test_summary_formats_qa_pairs_in_prompt(self, service, fake, summary_request):
        fake.default = SAMPLE_SUMMARY_RESPONSE
        service.generate_session_summary(summary_request)

        prompt = fake.last_call.user_prompt
        assert "Q1:" in prompt
        assert "Q2:" in prompt
        assert "microservices experience" in prompt
        assert "circuit breakers" in prompt


# --- Utility Tests ---


class TestEnsureNonEmptyList:
    """Test the _ensure_non_empty_list() static method."""

    def test_valid_list_passes_through(self):
        result = LLMService._ensure_non_empty_list(["a", "b", "c"], "fallback")
        assert result == ["a", "b", "c"]

    def test_empty_list_uses_fallback(self):
        result = LLMService._ensure_non_empty_list([], "fallback value")
        assert result == ["fallback value"]

    def test_none_uses_fallback(self):
        result = LLMService._ensure_non_empty_list(None, "fallback")
        assert result == ["fallback"]

    def test_non_list_uses_fallback(self):
        result = LLMService._ensure_non_empty_list("not a list", "fallback")
        assert result == ["fallback"]

    def test_filters_empty_strings(self):
        result = LLMService._ensure_non_empty_list(["a", "", None, "b"], "fallback")
        assert result == ["a", "b"]

    def test_all_empty_items_uses_fallback(self):
        result = LLMService._ensure_non_empty_list(["", None, ""], "fallback")
        assert result == ["fallback"]


# --- ServiceRegistry Integration Tests ---


class TestLLMServiceRegistration:
    """Test that LLMService integrates with ServiceRegistry."""

    def test_register_in_service_registry(self, fake):
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = LLMService(llm_client=fake)
        registry.register("llm_service", service)

        assert registry.llm_service is service
        service.shutdown()

    def test_shutdown_via_registry(self, fake):
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = LLMService(llm_client=fake)
        registry.register("llm_service", service)
        registry.shutdown()

        assert fake.closed is True
