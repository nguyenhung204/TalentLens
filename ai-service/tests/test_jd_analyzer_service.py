"""Tests for JDAnalyzerService - Job Description analysis using LLM (Ollama).

Validates Requirements: 7.3, 7.4, 7.5
"""

import json
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx
import pytest

# Add src path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from extraction.jd_analyzer import (
    JDAnalysisError,
    JDAnalysisResult,
    JDAnalyzerService,
    SYSTEM_PROMPT,
    USER_PROMPT_TEMPLATE,
)


SAMPLE_JD_TEXT = """
Senior Software Engineer - Backend

We are looking for a Senior Software Engineer to join our backend team.
You will design and implement scalable microservices, mentor junior developers,
and collaborate with cross-functional teams.

Requirements:
- 5+ years of experience in backend development
- Strong proficiency in Python, Go, or Java
- Experience with microservices architecture and distributed systems
- Familiarity with cloud platforms (AWS, GCP)
- Knowledge of databases (PostgreSQL, Redis, MongoDB)
- Experience with CI/CD pipelines and containerization (Docker, Kubernetes)

Responsibilities:
- Design and implement backend microservices
- Write clean, maintainable, and well-tested code
- Participate in code reviews and architectural discussions
- Mentor junior team members
- Collaborate with product managers to define technical requirements
"""

SAMPLE_LLM_RESPONSE = json.dumps(
    {
        "competencies": [
            "system design",
            "mentoring",
            "cross-functional collaboration",
            "technical leadership",
        ],
        "required_skills": [
            "Python",
            "Go",
            "Java",
            "microservices",
            "AWS",
            "GCP",
            "PostgreSQL",
            "Redis",
            "MongoDB",
            "Docker",
            "Kubernetes",
            "CI/CD",
        ],
        "experience_level": "senior",
        "key_responsibilities": [
            "Design and implement backend microservices",
            "Write clean, maintainable, and well-tested code",
            "Participate in code reviews and architectural discussions",
            "Mentor junior team members",
            "Collaborate with product managers",
        ],
    }
)


class TestJDAnalyzerServiceInit:
    """Test JDAnalyzerService initialization."""

    def test_default_init(self):
        """Service initializes with default Ollama URL and model."""
        service = JDAnalyzerService()
        assert service._ollama_url == "http://ollama:11434"
        assert service._model == "llama3.2"
        assert service._timeout == 20.0

    def test_custom_init(self):
        """Service accepts custom ollama_url, model, and timeout."""
        service = JDAnalyzerService(
            ollama_url="http://localhost:11434/",
            model="mistral",
            timeout=30.0,
        )
        # Trailing slash should be stripped
        assert service._ollama_url == "http://localhost:11434"
        assert service._model == "mistral"
        assert service._timeout == 30.0

    def test_shutdown_closes_client(self):
        """shutdown() should close the httpx client."""
        service = JDAnalyzerService()
        service.shutdown()
        # After shutdown, client should be closed
        assert service._client.is_closed


class TestJDAnalyzerServiceAnalyze:
    """Test the analyze() method with mocked HTTP calls."""

    @pytest.fixture
    def service(self):
        svc = JDAnalyzerService(ollama_url="http://test-ollama:11434")
        yield svc
        svc.shutdown()

    def test_successful_analysis(self, service):
        """analyze() returns a complete JDAnalysisResult on successful LLM call."""
        mock_response = httpx.Response(
            status_code=200,
            json={"response": SAMPLE_LLM_RESPONSE},
            request=httpx.Request("POST", "http://test-ollama:11434/api/generate"),
        )
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.analyze("jd-123", SAMPLE_JD_TEXT)

        assert isinstance(result, JDAnalysisResult)
        assert result.jd_id == "jd-123"
        assert "system design" in result.competencies
        assert "Python" in result.required_skills
        assert result.experience_level == "senior"
        assert len(result.key_responsibilities) == 5
        assert result.processing_time_ms >= 0

    def test_analysis_preserves_jd_id(self, service):
        """analyze() correctly associates the jd_id with the result."""
        mock_response = httpx.Response(
            status_code=200,
            json={"response": SAMPLE_LLM_RESPONSE},
            request=httpx.Request("POST", "http://test-ollama:11434/api/generate"),
        )
        with patch.object(service._client, "post", return_value=mock_response):
            result = service.analyze("unique-jd-456", SAMPLE_JD_TEXT)

        assert result.jd_id == "unique-jd-456"

    def test_analysis_calls_correct_endpoint(self, service):
        """analyze() posts to /api/generate with correct payload."""
        mock_response = httpx.Response(
            status_code=200,
            json={"response": SAMPLE_LLM_RESPONSE},
            request=httpx.Request("POST", "http://test-ollama:11434/api/generate"),
        )
        with patch.object(service._client, "post", return_value=mock_response) as mock_post:
            service.analyze("jd-1", SAMPLE_JD_TEXT)

        mock_post.assert_called_once()
        call_args = mock_post.call_args
        assert call_args[0][0] == "http://test-ollama:11434/api/generate"
        payload = call_args[1]["json"]
        assert payload["model"] == "llama3.2"
        assert payload["stream"] is False
        assert SAMPLE_JD_TEXT in payload["prompt"]
        assert payload["system"] == SYSTEM_PROMPT

    def test_timeout_raises_jd_analysis_error(self, service):
        """analyze() raises JDAnalysisError on timeout."""
        with patch.object(
            service._client, "post", side_effect=httpx.ReadTimeout("timed out")
        ):
            with pytest.raises(JDAnalysisError, match="timed out"):
                service.analyze("jd-timeout", SAMPLE_JD_TEXT)

    def test_http_error_raises_jd_analysis_error(self, service):
        """analyze() raises JDAnalysisError on HTTP errors."""
        mock_response = httpx.Response(status_code=500, text="Internal Server Error")
        mock_response._request = httpx.Request("POST", "http://test-ollama:11434/api/generate")
        with patch.object(
            service._client,
            "post",
            side_effect=httpx.HTTPStatusError(
                "Server Error", request=mock_response._request, response=mock_response
            ),
        ):
            with pytest.raises(JDAnalysisError, match="HTTP 500"):
                service.analyze("jd-500", SAMPLE_JD_TEXT)

    def test_connection_error_raises_jd_analysis_error(self, service):
        """analyze() raises JDAnalysisError on connection errors."""
        with patch.object(
            service._client,
            "post",
            side_effect=httpx.ConnectError("Connection refused"),
        ):
            with pytest.raises(JDAnalysisError, match="Connection refused"):
                service.analyze("jd-conn", SAMPLE_JD_TEXT)

    def test_error_includes_jd_id(self, service):
        """JDAnalysisError should include the jd_id."""
        with patch.object(
            service._client, "post", side_effect=httpx.ReadTimeout("timed out")
        ):
            with pytest.raises(JDAnalysisError) as exc_info:
                service.analyze("my-jd-id", SAMPLE_JD_TEXT)
            assert exc_info.value.jd_id == "my-jd-id"


class TestJDAnalyzerServiceParsing:
    """Test the response parsing logic."""

    @pytest.fixture
    def service(self):
        svc = JDAnalyzerService()
        yield svc
        svc.shutdown()

    def test_parse_clean_json(self, service):
        """_parse_response handles clean JSON correctly."""
        raw = json.dumps({
            "competencies": ["leadership", "problem-solving"],
            "required_skills": ["Python", "AWS"],
            "experience_level": "senior",
            "key_responsibilities": ["Design systems", "Lead team"],
        })
        result = service._parse_response(raw)
        assert result["competencies"] == ["leadership", "problem-solving"]
        assert result["required_skills"] == ["Python", "AWS"]
        assert result["experience_level"] == "senior"
        assert result["key_responsibilities"] == ["Design systems", "Lead team"]

    def test_parse_json_with_surrounding_text(self, service):
        """_parse_response extracts JSON from surrounding text."""
        raw = 'Here is the analysis:\n{"competencies": ["coding"], "required_skills": ["Java"], "experience_level": "mid-level", "key_responsibilities": ["Write code"]}\nDone.'
        result = service._parse_response(raw)
        assert result["competencies"] == ["coding"]
        assert result["experience_level"] == "mid-level"

    def test_parse_json_in_markdown_code_block(self, service):
        """_parse_response extracts JSON from markdown code blocks."""
        raw = '```json\n{"competencies": ["teamwork"], "required_skills": ["React"], "experience_level": "junior", "key_responsibilities": ["Build UIs"]}\n```'
        result = service._parse_response(raw)
        assert result["competencies"] == ["teamwork"]
        assert result["required_skills"] == ["React"]

    def test_parse_invalid_json_raises_error(self, service):
        """_parse_response raises JDAnalysisError for unparseable responses."""
        raw = "This is not JSON at all. No braces here."
        with pytest.raises(JDAnalysisError, match="Failed to parse"):
            service._parse_response(raw)

    def test_parse_handles_missing_fields(self, service):
        """_parse_response fills defaults for missing fields."""
        raw = json.dumps({"competencies": ["leadership"]})
        result = service._parse_response(raw)
        assert result["competencies"] == ["leadership"]
        assert result["required_skills"] == []
        assert result["experience_level"] == "unknown"
        assert result["key_responsibilities"] == []

    def test_parse_handles_alternate_field_names(self, service):
        """_parse_response accepts alternate field names (skills, responsibilities)."""
        raw = json.dumps({
            "competencies": ["leadership"],
            "skills": ["Python", "Go"],
            "experience_level": "senior",
            "responsibilities": ["Design systems"],
        })
        result = service._parse_response(raw)
        assert result["required_skills"] == ["Python", "Go"]
        assert result["key_responsibilities"] == ["Design systems"]

    def test_parse_filters_empty_values(self, service):
        """_parse_response filters out empty/None values from lists."""
        raw = json.dumps({
            "competencies": ["leadership", "", None, "teamwork"],
            "required_skills": ["Python", ""],
            "experience_level": "senior",
            "key_responsibilities": ["Design"],
        })
        result = service._parse_response(raw)
        assert result["competencies"] == ["leadership", "teamwork"]
        assert result["required_skills"] == ["Python"]


class TestJDAnalysisResult:
    """Test the JDAnalysisResult dataclass."""

    def test_create_result(self):
        """JDAnalysisResult stores all fields correctly."""
        result = JDAnalysisResult(
            jd_id="jd-abc",
            competencies=["problem-solving", "leadership"],
            required_skills=["Python", "Docker"],
            experience_level="senior",
            key_responsibilities=["Design", "Review"],
            processing_time_ms=1500,
        )
        assert result.jd_id == "jd-abc"
        assert len(result.competencies) == 2
        assert len(result.required_skills) == 2
        assert result.experience_level == "senior"
        assert len(result.key_responsibilities) == 2
        assert result.processing_time_ms == 1500


class TestJDAnalyzerServiceRegistration:
    """Test that JDAnalyzerService integrates with ServiceRegistry."""

    def test_register_in_service_registry(self):
        """JDAnalyzerService can be registered in ServiceRegistry."""
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = JDAnalyzerService(ollama_url="http://localhost:11434")
        registry.register("jd_analyzer_service", service)
        assert registry.jd_analyzer_service is service
        service.shutdown()

    def test_shutdown_via_registry(self):
        """ServiceRegistry.shutdown() calls JDAnalyzerService.shutdown()."""
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = JDAnalyzerService(ollama_url="http://localhost:11434")
        registry.register("jd_analyzer_service", service)
        registry.shutdown()
        assert service._client.is_closed
