"""Tests for LLMService - LLM-based question generation, answer evaluation, and session summary.

Validates Requirements: 4.5, 4.8, 14.1, 14.2, 14.3, 14.4
"""

import json
import sys
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

# Add src path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from interview.llm_service import (
    LLMService,
    LLMServiceError,
    QUESTION_GENERATION_TIMEOUT,
    ANSWER_EVALUATION_TIMEOUT,
    SESSION_SUMMARY_TIMEOUT,
    QUESTION_GENERATION_SYSTEM_PROMPT,
    ANSWER_EVALUATION_SYSTEM_PROMPT,
    SESSION_SUMMARY_SYSTEM_PROMPT,
    LANGUAGE_SYSTEM_INSTRUCTIONS,
    CONVERSATIONAL_STYLE_INSTRUCTION,
    BRIEF_ANSWER_THRESHOLD,
    COMPREHENSIVE_ANSWER_THRESHOLD,
)

# Need to import generated protobufs
import generated_imports  # noqa: F401
import ai_service_pb2 as pb2


# --- Sample LLM Responses ---

SAMPLE_QUESTION_RESPONSE = json.dumps({
    "question_text": "Can you describe a time when you designed a microservices architecture? What challenges did you face?",
    "topic": "system design",
    "difficulty_level": "medium",
})

SAMPLE_EVALUATION_RESPONSE = json.dumps({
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
    "follow_up_suggestion": "How did you handle data consistency between your microservices?",
})

SAMPLE_SUMMARY_RESPONSE = json.dumps({
    "overall_score": 7.2,
    "performance_rating": "good",
    "summary_text": "The candidate demonstrated solid technical knowledge with good communication skills. Areas for growth include system design depth and scalability discussions.",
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
})


# --- Fixtures ---


@pytest.fixture
def service():
    """Create an LLMService instance for testing."""
    svc = LLMService(ollama_url="http://test-ollama:11434", model="test-model")
    yield svc
    svc.shutdown()


@pytest.fixture
def question_request():
    """Create a sample QuestionRequest."""
    return pb2.QuestionRequest(
        session_id="session-123",
        job_description_text="Senior Backend Engineer at TechCorp. Requirements: Python, microservices, AWS.",
        competencies=["system design", "backend development", "cloud architecture"],
        cv_data=pb2.CVData(
            skills=["Python", "Go", "AWS", "Docker"],
            experience=["5 years at StartupX building microservices", "3 years at BigCo on distributed systems"],
            education=["MSc Computer Science"],
            raw_text="Full CV text here...",
        ),
        question_index=0,
    )


@pytest.fixture
def evaluation_request():
    """Create a sample EvaluationRequest."""
    return pb2.EvaluationRequest(
        question_id="q-456",
        session_id="session-123",
        question_text="Describe your experience with microservices architecture.",
        answer_text="I built a microservices system at my previous company using Python and Kubernetes. We had 12 services communicating via gRPC and Kafka.",
        job_description_text="Senior Backend Engineer. Requirements: microservices, distributed systems.",
        competencies=["system design", "backend development"],
    )


@pytest.fixture
def summary_request():
    """Create a sample SessionSummaryRequest."""
    return pb2.SessionSummaryRequest(
        session_id="session-123",
        questions_and_answers=[
            pb2.QuestionAndAnswer(
                question_id="q-1",
                question_text="Tell me about your microservices experience.",
                answer_text="I built a 12-service architecture using Python and Kubernetes.",
                score=7.5,
            ),
            pb2.QuestionAndAnswer(
                question_id="q-2",
                question_text="How do you handle distributed system failures?",
                answer_text="I use circuit breakers, retries with backoff, and graceful degradation.",
                score=8.0,
            ),
        ],
    )


def _mock_ollama_response(response_text: str) -> httpx.Response:
    """Create a mock Ollama API response."""
    return httpx.Response(
        status_code=200,
        json={"response": response_text},
        request=httpx.Request("POST", "http://test-ollama:11434/api/generate"),
    )


# --- Initialization Tests ---


class TestLLMServiceInit:
    """Test LLMService initialization."""

    def test_default_init(self):
        """Service initializes with default Ollama URL and model."""
        service = LLMService()
        assert service._ollama_url == "http://ollama:11434"
        assert service._model == "llama3.2"
        service.shutdown()

    def test_custom_init(self):
        """Service accepts custom ollama_url and model."""
        service = LLMService(
            ollama_url="http://localhost:11434/",
            model="mistral",
        )
        # Trailing slash should be stripped
        assert service._ollama_url == "http://localhost:11434"
        assert service._model == "mistral"
        service.shutdown()

    def test_shutdown_closes_client(self):
        """shutdown() should close the httpx client."""
        service = LLMService()
        service.shutdown()
        assert service._client.is_closed


# --- Question Generation Tests ---


class TestGenerateQuestion:
    """Test the generate_question() method."""

    def test_successful_question_generation(self, service, question_request):
        """generate_question() returns a valid QuestionResponse on success."""
        mock_response = _mock_ollama_response(SAMPLE_QUESTION_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.generate_question(question_request)

        assert isinstance(result, pb2.QuestionResponse)
        assert result.question_id  # Should be a non-empty UUID
        assert "microservices" in result.question_text
        assert result.topic == "system design"
        assert result.difficulty_level == "medium"

    def test_question_generation_calls_correct_endpoint(self, service, question_request):
        """generate_question() posts to /api/generate with correct payload."""
        mock_response = _mock_ollama_response(SAMPLE_QUESTION_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response) as mock_post:
            service.generate_question(question_request)

        mock_post.assert_called_once()
        call_args = mock_post.call_args
        assert call_args[0][0] == "http://test-ollama:11434/api/generate"
        payload = call_args[1]["json"]
        assert payload["model"] == "test-model"
        assert payload["stream"] is False
        # System prompt now includes language instruction + conversational style + phase + base prompt
        assert QUESTION_GENERATION_SYSTEM_PROMPT in payload["system"]
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["en"] in payload["system"]
        assert CONVERSATIONAL_STYLE_INSTRUCTION in payload["system"]
        # User prompt should contain job description and CV skills
        assert "TechCorp" in payload["prompt"]
        assert "Python" in payload["prompt"]

    def test_question_generation_uses_correct_timeout(self, service, question_request):
        """generate_question() uses the 10-second timeout."""
        mock_response = _mock_ollama_response(SAMPLE_QUESTION_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response) as mock_post:
            service.generate_question(question_request)

        call_args = mock_post.call_args
        timeout = call_args[1]["timeout"]
        assert timeout.read == QUESTION_GENERATION_TIMEOUT

    def test_question_generation_timeout_raises_error(self, service, question_request):
        """generate_question() raises LLMServiceError on timeout."""
        with patch.object(
            service._client, "post", side_effect=httpx.ReadTimeout("timed out")
        ):
            with pytest.raises(LLMServiceError, match="Question generation failed"):
                service.generate_question(question_request)

    def test_question_generation_http_error_raises_error(self, service, question_request):
        """generate_question() raises LLMServiceError on HTTP errors."""
        mock_resp = httpx.Response(status_code=500, text="Internal Server Error")
        mock_resp._request = httpx.Request("POST", "http://test-ollama:11434/api/generate")
        with patch.object(
            service._client,
            "post",
            side_effect=httpx.HTTPStatusError(
                "Server Error", request=mock_resp._request, response=mock_resp
            ),
        ):
            with pytest.raises(LLMServiceError):
                service.generate_question(question_request)

    def test_question_generation_error_includes_session_id(self, service, question_request):
        """LLMServiceError should include session_id."""
        with patch.object(
            service._client, "post", side_effect=httpx.ReadTimeout("timed out")
        ):
            with pytest.raises(LLMServiceError) as exc_info:
                service.generate_question(question_request)
            assert exc_info.value.session_id == "session-123"
            assert exc_info.value.operation == "generate_question"

    def test_question_generation_handles_malformed_json(self, service, question_request):
        """generate_question() raises LLMServiceError for unparseable LLM output."""
        mock_response = _mock_ollama_response("This is not JSON at all")
        with patch.object(service._client, "post", return_value=mock_response):
            with pytest.raises(LLMServiceError, match="Failed to parse"):
                service.generate_question(question_request)

    def test_question_generation_handles_json_in_markdown(self, service, question_request):
        """generate_question() extracts JSON from markdown code blocks."""
        markdown_response = '```json\n{"question_text": "What is your approach to testing?", "topic": "testing", "difficulty_level": "easy"}\n```'
        mock_response = _mock_ollama_response(markdown_response)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.generate_question(question_request)

        assert result.question_text == "What is your approach to testing?"
        assert result.topic == "testing"
        assert result.difficulty_level == "easy"

    def test_question_generation_with_empty_cv_data(self, service):
        """generate_question() handles requests with minimal CV data."""
        request = pb2.QuestionRequest(
            session_id="session-empty",
            job_description_text="Software Engineer position.",
            competencies=[],
            cv_data=pb2.CVData(),
            question_index=0,
        )
        mock_response = _mock_ollama_response(SAMPLE_QUESTION_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.generate_question(request)

        assert result.question_text  # Should still produce a valid response


# --- Answer Evaluation Tests ---


class TestEvaluateAnswer:
    """Test the evaluate_answer() method."""

    def test_successful_evaluation(self, service, evaluation_request):
        """evaluate_answer() returns a valid EvaluationResponse on success."""
        mock_response = _mock_ollama_response(SAMPLE_EVALUATION_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.evaluate_answer(evaluation_request)

        assert isinstance(result, pb2.EvaluationResponse)
        assert result.score == 7.5
        assert len(result.strengths) == 2
        assert len(result.weaknesses) == 2
        assert len(result.improvement_suggestions) == 2
        assert "data consistency" in result.follow_up_suggestion

    def test_evaluation_score_clamped_to_range(self, service, evaluation_request):
        """evaluate_answer() clamps score to [0.0, 10.0] range."""
        # Score above 10
        high_score_response = json.dumps({
            "score": 15.0,
            "strengths": ["Great"],
            "weaknesses": ["Minor issue"],
            "improvement_suggestions": ["Keep going"],
            "follow_up_suggestion": "Tell me more.",
        })
        mock_response = _mock_ollama_response(high_score_response)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.evaluate_answer(evaluation_request)
        assert result.score == 10.0

        # Score below 0
        low_score_response = json.dumps({
            "score": -2.0,
            "strengths": ["Tried"],
            "weaknesses": ["Major gaps"],
            "improvement_suggestions": ["Study more"],
            "follow_up_suggestion": "Start from basics.",
        })
        mock_response = _mock_ollama_response(low_score_response)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.evaluate_answer(evaluation_request)
        assert result.score == 0.0

    def test_evaluation_ensures_non_empty_lists(self, service, evaluation_request):
        """evaluate_answer() ensures all list fields have at least one item."""
        sparse_response = json.dumps({
            "score": 5.0,
            "strengths": [],
            "weaknesses": [],
            "improvement_suggestions": [],
            "follow_up_suggestion": "",
        })
        mock_response = _mock_ollama_response(sparse_response)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.evaluate_answer(evaluation_request)

        assert len(result.strengths) >= 1
        assert len(result.weaknesses) >= 1
        assert len(result.improvement_suggestions) >= 1

    def test_evaluation_calls_correct_endpoint(self, service, evaluation_request):
        """evaluate_answer() posts to /api/generate with correct payload."""
        mock_response = _mock_ollama_response(SAMPLE_EVALUATION_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response) as mock_post:
            service.evaluate_answer(evaluation_request)

        mock_post.assert_called_once()
        call_args = mock_post.call_args
        payload = call_args[1]["json"]
        # System prompt now includes language instruction prepended to evaluation prompt
        assert ANSWER_EVALUATION_SYSTEM_PROMPT in payload["system"]
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["en"] in payload["system"]
        # User prompt should contain question and answer
        assert "microservices architecture" in payload["prompt"]
        assert "12 services" in payload["prompt"]

    def test_evaluation_uses_correct_timeout(self, service, evaluation_request):
        """evaluate_answer() uses the 15-second timeout."""
        mock_response = _mock_ollama_response(SAMPLE_EVALUATION_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response) as mock_post:
            service.evaluate_answer(evaluation_request)

        call_args = mock_post.call_args
        timeout = call_args[1]["timeout"]
        assert timeout.read == ANSWER_EVALUATION_TIMEOUT

    def test_evaluation_timeout_raises_error(self, service, evaluation_request):
        """evaluate_answer() raises LLMServiceError on timeout."""
        with patch.object(
            service._client, "post", side_effect=httpx.ReadTimeout("timed out")
        ):
            with pytest.raises(LLMServiceError, match="Answer evaluation failed"):
                service.evaluate_answer(evaluation_request)

    def test_evaluation_error_includes_metadata(self, service, evaluation_request):
        """LLMServiceError includes operation and session_id."""
        with patch.object(
            service._client, "post", side_effect=httpx.ReadTimeout("timed out")
        ):
            with pytest.raises(LLMServiceError) as exc_info:
                service.evaluate_answer(evaluation_request)
            assert exc_info.value.session_id == "session-123"
            assert exc_info.value.operation == "evaluate_answer"

    def test_evaluation_handles_invalid_score_type(self, service, evaluation_request):
        """evaluate_answer() handles non-numeric score gracefully."""
        invalid_score_response = json.dumps({
            "score": "high",
            "strengths": ["Good effort"],
            "weaknesses": ["Needs work"],
            "improvement_suggestions": ["Practice more"],
            "follow_up_suggestion": "Next question.",
        })
        mock_response = _mock_ollama_response(invalid_score_response)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.evaluate_answer(evaluation_request)

        # Should fallback to 5.0
        assert result.score == 5.0


# --- Session Summary Tests ---


class TestGenerateSessionSummary:
    """Test the generate_session_summary() method."""

    def test_successful_summary_generation(self, service, summary_request):
        """generate_session_summary() returns a valid SessionSummaryResponse."""
        mock_response = _mock_ollama_response(SAMPLE_SUMMARY_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.generate_session_summary(summary_request)

        assert isinstance(result, pb2.SessionSummaryResponse)
        assert result.session_id == "session-123"
        assert abs(result.overall_score - 7.2) < 0.01
        assert result.performance_rating == "good"
        assert "solid technical knowledge" in result.summary_text
        assert len(result.strengths) == 3
        assert len(result.areas_for_improvement) == 2
        assert len(result.recommendations) == 2

    def test_summary_score_clamped_to_range(self, service, summary_request):
        """generate_session_summary() clamps score to [0.0, 10.0]."""
        high_score_response = json.dumps({
            "overall_score": 12.0,
            "performance_rating": "excellent",
            "summary_text": "Outstanding performance.",
            "strengths": ["Exceptional"],
            "areas_for_improvement": ["Minor areas"],
            "recommendations": ["Keep it up"],
        })
        mock_response = _mock_ollama_response(high_score_response)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.generate_session_summary(summary_request)
        assert result.overall_score == 10.0

    def test_summary_derives_rating_from_score(self, service, summary_request):
        """generate_session_summary() derives performance_rating from score if invalid."""
        no_rating_response = json.dumps({
            "overall_score": 8.5,
            "performance_rating": "invalid_rating",
            "summary_text": "Great session.",
            "strengths": ["Strong"],
            "areas_for_improvement": ["Minor"],
            "recommendations": ["Continue"],
        })
        mock_response = _mock_ollama_response(no_rating_response)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.generate_session_summary(summary_request)
        assert result.performance_rating == "excellent"

    def test_summary_rating_thresholds(self, service, summary_request):
        """generate_session_summary() maps score to correct rating."""
        test_cases = [
            (9.0, "excellent"),
            (7.5, "good"),
            (5.5, "average"),
            (4.0, "needs improvement"),
            (2.0, "poor"),
        ]
        for score, expected_rating in test_cases:
            response = json.dumps({
                "overall_score": score,
                "performance_rating": "wrong",  # Force derivation from score
                "summary_text": "Session text.",
                "strengths": ["S1"],
                "areas_for_improvement": ["A1"],
                "recommendations": ["R1"],
            })
            mock_response = _mock_ollama_response(response)
            with patch.object(service._client, "post", return_value=mock_response):
                result = service.generate_session_summary(summary_request)
            assert result.performance_rating == expected_rating, (
                f"Score {score} should map to '{expected_rating}', got '{result.performance_rating}'"
            )

    def test_summary_ensures_non_empty_lists(self, service, summary_request):
        """generate_session_summary() ensures all list fields have at least one item."""
        sparse_response = json.dumps({
            "overall_score": 5.0,
            "performance_rating": "average",
            "summary_text": "Average session.",
            "strengths": [],
            "areas_for_improvement": [],
            "recommendations": [],
        })
        mock_response = _mock_ollama_response(sparse_response)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.generate_session_summary(summary_request)

        assert len(result.strengths) >= 1
        assert len(result.areas_for_improvement) >= 1
        assert len(result.recommendations) >= 1

    def test_summary_uses_correct_timeout(self, service, summary_request):
        """generate_session_summary() uses the 20-second timeout."""
        mock_response = _mock_ollama_response(SAMPLE_SUMMARY_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response) as mock_post:
            service.generate_session_summary(summary_request)

        call_args = mock_post.call_args
        timeout = call_args[1]["timeout"]
        assert timeout.read == SESSION_SUMMARY_TIMEOUT

    def test_summary_timeout_raises_error(self, service, summary_request):
        """generate_session_summary() raises LLMServiceError on timeout."""
        with patch.object(
            service._client, "post", side_effect=httpx.ReadTimeout("timed out")
        ):
            with pytest.raises(LLMServiceError, match="Session summary generation failed"):
                service.generate_session_summary(summary_request)

    def test_summary_with_empty_qa_pairs(self, service):
        """generate_session_summary() handles empty Q&A list."""
        request = pb2.SessionSummaryRequest(
            session_id="session-empty",
            questions_and_answers=[],
        )
        mock_response = _mock_ollama_response(SAMPLE_SUMMARY_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.generate_session_summary(request)

        assert result.session_id == "session-empty"

    def test_summary_formats_qa_pairs_in_prompt(self, service, summary_request):
        """generate_session_summary() includes formatted Q&A pairs in the prompt."""
        mock_response = _mock_ollama_response(SAMPLE_SUMMARY_RESPONSE)
        with patch.object(service._client, "post", return_value=mock_response) as mock_post:
            service.generate_session_summary(summary_request)

        call_args = mock_post.call_args
        payload = call_args[1]["json"]
        prompt = payload["prompt"]
        assert "Q1:" in prompt
        assert "Q2:" in prompt
        assert "microservices experience" in prompt
        assert "circuit breakers" in prompt


# --- JSON Parsing Tests ---


class TestParseJsonResponse:
    """Test the _parse_json_response() method."""

    @pytest.fixture
    def service(self):
        svc = LLMService()
        yield svc
        svc.shutdown()

    def test_parse_clean_json(self, service):
        """_parse_json_response handles clean JSON."""
        raw = json.dumps({"key": "value", "list": [1, 2, 3]})
        result = service._parse_json_response(raw)
        assert result["key"] == "value"
        assert result["list"] == [1, 2, 3]

    def test_parse_json_with_surrounding_text(self, service):
        """_parse_json_response extracts JSON from surrounding text."""
        raw = 'Here is the result:\n{"score": 8.5, "feedback": "good"}\nDone.'
        result = service._parse_json_response(raw)
        assert result["score"] == 8.5

    def test_parse_json_in_markdown_code_block(self, service):
        """_parse_json_response extracts JSON from markdown code blocks."""
        raw = '```json\n{"score": 9.0, "feedback": "excellent"}\n```'
        result = service._parse_json_response(raw)
        assert result["score"] == 9.0

    def test_parse_invalid_json_raises_error(self, service):
        """_parse_json_response raises LLMServiceError for unparseable responses."""
        raw = "This is not JSON at all. No braces here."
        with pytest.raises(LLMServiceError, match="Failed to parse"):
            service._parse_json_response(raw)


# --- Utility Tests ---


class TestEnsureNonEmptyList:
    """Test the _ensure_non_empty_list() static method."""

    def test_valid_list_passes_through(self):
        """Non-empty list passes through unchanged."""
        result = LLMService._ensure_non_empty_list(["a", "b", "c"], "fallback")
        assert result == ["a", "b", "c"]

    def test_empty_list_uses_fallback(self):
        """Empty list returns fallback."""
        result = LLMService._ensure_non_empty_list([], "fallback value")
        assert result == ["fallback value"]

    def test_none_uses_fallback(self):
        """None input returns fallback."""
        result = LLMService._ensure_non_empty_list(None, "fallback")
        assert result == ["fallback"]

    def test_non_list_uses_fallback(self):
        """Non-list input returns fallback."""
        result = LLMService._ensure_non_empty_list("not a list", "fallback")
        assert result == ["fallback"]

    def test_filters_empty_strings(self):
        """Filters out empty/falsy items."""
        result = LLMService._ensure_non_empty_list(["a", "", None, "b"], "fallback")
        assert result == ["a", "b"]

    def test_all_empty_items_uses_fallback(self):
        """List with only empty items returns fallback."""
        result = LLMService._ensure_non_empty_list(["", None, ""], "fallback")
        assert result == ["fallback"]


# --- ServiceRegistry Integration Tests ---


class TestLLMServiceRegistration:
    """Test that LLMService integrates with ServiceRegistry."""

    def test_register_in_service_registry(self):
        """LLMService can be registered in ServiceRegistry."""
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = LLMService(ollama_url="http://localhost:11434")
        registry.register("llm_service", service)
        assert registry.llm_service is service
        service.shutdown()

    def test_shutdown_via_registry(self):
        """ServiceRegistry.shutdown() calls LLMService.shutdown()."""
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = LLMService(ollama_url="http://localhost:11434")
        registry.register("llm_service", service)
        registry.shutdown()
        assert service._client.is_closed
