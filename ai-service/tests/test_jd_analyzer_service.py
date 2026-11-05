"""Tests for the OpenAI-backed JD analyzer contract."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.llm_client import LLMClientError
from cv_analysis.llm_client.settings import load_settings
from extraction.jd_analyzer import (
    JDAnalysisError,
    JDAnalysisResult,
    JDAnalyzerService,
    SYSTEM_PROMPT,
    USER_PROMPT_TEMPLATE,
)


SAMPLE_JD_TEXT = """
Senior Software Engineer - Backend

Design scalable microservices, mentor engineers, and collaborate with product.
Requirements: Python, Go, PostgreSQL, Redis, Docker, Kubernetes, and 5+ years
of backend experience.
"""

SAMPLE_LLM_RESPONSE = {
    "competencies": ["system design", "mentoring", "technical leadership"],
    "required_skills": ["Python", "Go", "PostgreSQL", "Redis"],
    "experience_level": "senior",
    "key_responsibilities": [
        "Design backend microservices",
        "Mentor junior engineers",
    ],
}


class TestJDAnalyzerServiceInit:
    def test_default_init_uses_heavy_openai_client(self):
        service = JDAnalyzerService()
        try:
            assert service._timeout == 20.0
            assert service._llm_client._model == load_settings().heavy_model
        finally:
            service.shutdown()

    def test_custom_init_accepts_an_llm_adapter_and_timeout(self):
        llm = MagicMock()
        service = JDAnalyzerService(llm_client=llm, timeout=30.0)

        assert service._llm_client is llm
        assert service._timeout == 30.0

    def test_shutdown_closes_owned_adapter_when_supported(self):
        llm = MagicMock()
        service = JDAnalyzerService(llm_client=llm)

        service.shutdown()

        llm.close.assert_called_once_with()


class TestJDAnalyzerServiceAnalyze:
    @pytest.fixture
    def service(self):
        llm = MagicMock()
        llm.generate_json.return_value = SAMPLE_LLM_RESPONSE
        service = JDAnalyzerService(llm_client=llm)
        yield service, llm
        service.shutdown()

    def test_successful_analysis_returns_complete_result(self, service):
        analyzer, _ = service

        result = analyzer.analyze("jd-123", SAMPLE_JD_TEXT)

        assert isinstance(result, JDAnalysisResult)
        assert result.jd_id == "jd-123"
        assert "system design" in result.competencies
        assert "Python" in result.required_skills
        assert result.experience_level == "senior"
        assert len(result.key_responsibilities) == 2
        assert result.processing_time_ms >= 0

    def test_analysis_calls_structured_llm_adapter(self, service):
        analyzer, llm = service

        analyzer.analyze("jd-1", SAMPLE_JD_TEXT)

        llm.generate_json.assert_called_once_with(
            system_prompt=SYSTEM_PROMPT,
            user_prompt=USER_PROMPT_TEMPLATE.format(description_text=SAMPLE_JD_TEXT),
            temperature=0.1,
            max_tokens=2048,
        )

    def test_llm_error_is_wrapped_with_jd_id(self, service):
        analyzer, llm = service
        llm.generate_json.side_effect = LLMClientError(
            "OpenAI API timeout", model="test-model"
        )

        with pytest.raises(JDAnalysisError, match="JD analysis failed") as exc_info:
            analyzer.analyze("my-jd-id", SAMPLE_JD_TEXT)

        assert exc_info.value.jd_id == "my-jd-id"


class TestJDAnalyzerServiceNormalization:
    @pytest.fixture
    def service(self):
        service = JDAnalyzerService(llm_client=MagicMock())
        yield service
        service.shutdown()

    def test_normalizes_complete_structured_response(self, service):
        result = service._validate_and_normalize(SAMPLE_LLM_RESPONSE)

        assert result["competencies"] == SAMPLE_LLM_RESPONSE["competencies"]
        assert result["required_skills"] == SAMPLE_LLM_RESPONSE["required_skills"]
        assert result["experience_level"] == "senior"
        assert result["key_responsibilities"] == SAMPLE_LLM_RESPONSE["key_responsibilities"]

    def test_normalizes_alternate_field_names_and_defaults(self, service):
        result = service._validate_and_normalize(
            {
                "competencies": ["leadership", "", None],
                "skills": ["Python", ""],
                "level": "lead",
                "responsibilities": ["Design systems", None],
            }
        )

        assert result == {
            "competencies": ["leadership"],
            "required_skills": ["Python"],
            "experience_level": "lead",
            "key_responsibilities": ["Design systems"],
        }

    def test_non_list_fields_become_safe_defaults(self, service):
        result = service._validate_and_normalize(
            {
                "competencies": "leadership",
                "required_skills": None,
                "experience_level": "",
                "key_responsibilities": {"bad": "shape"},
            }
        )

        assert result == {
            "competencies": [],
            "required_skills": [],
            "experience_level": "unknown",
            "key_responsibilities": [],
        }


class TestJDAnalysisResult:
    def test_create_result(self):
        result = JDAnalysisResult(
            jd_id="jd-abc",
            competencies=["problem-solving", "leadership"],
            required_skills=["Python", "Docker"],
            experience_level="senior",
            key_responsibilities=["Design", "Review"],
            processing_time_ms=1500,
        )

        assert result.jd_id == "jd-abc"
        assert result.required_skills == ["Python", "Docker"]
        assert result.processing_time_ms == 1500


class TestJDAnalyzerServiceRegistration:
    def test_register_in_service_registry(self):
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = JDAnalyzerService(llm_client=MagicMock())
        registry.register("jd_analyzer_service", service)

        assert registry.jd_analyzer_service is service
        service.shutdown()

    def test_shutdown_via_registry_closes_llm_adapter(self):
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        llm = MagicMock()
        registry.register("jd_analyzer_service", JDAnalyzerService(llm_client=llm))

        registry.shutdown()

        llm.close.assert_called_once_with()
