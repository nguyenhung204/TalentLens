"""Tests for cv.processed event payload input validation."""

import pytest

from src.cv_analysis.service import CVAnalysisService


class TestValidateCvProcessedPayload:
    """Tests for validate_cv_processed_payload static method."""

    def test_valid_payload_returns_true(self):
        """Valid payload with all required fields passes validation."""
        payload = {
            "userId": "user-123",
            "fileId": "file-456",
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is True
        assert error is None

    def test_valid_payload_with_empty_structured_data(self):
        """Empty structuredData dict is valid (will be processed with degraded scores)."""
        payload = {
            "userId": "user-123",
            "fileId": "file-456",
            "structuredData": {},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is True
        assert error is None

    def test_missing_user_id_returns_invalid(self):
        """Payload without userId is invalid."""
        payload = {
            "fileId": "file-456",
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "userId" in error

    def test_empty_string_user_id_returns_invalid(self):
        """Payload with empty string userId is invalid."""
        payload = {
            "userId": "",
            "fileId": "file-456",
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "userId" in error

    def test_whitespace_only_user_id_returns_invalid(self):
        """Payload with whitespace-only userId is invalid."""
        payload = {
            "userId": "   ",
            "fileId": "file-456",
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "userId" in error

    def test_non_string_user_id_returns_invalid(self):
        """Payload with non-string userId is invalid."""
        payload = {
            "userId": 123,
            "fileId": "file-456",
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "userId" in error

    def test_missing_file_id_returns_invalid(self):
        """Payload without fileId is invalid."""
        payload = {
            "userId": "user-123",
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "fileId" in error

    def test_empty_string_file_id_returns_invalid(self):
        """Payload with empty string fileId is invalid."""
        payload = {
            "userId": "user-123",
            "fileId": "",
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "fileId" in error

    def test_whitespace_only_file_id_returns_invalid(self):
        """Payload with whitespace-only fileId is invalid."""
        payload = {
            "userId": "user-123",
            "fileId": "  \t ",
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "fileId" in error

    def test_non_string_file_id_returns_invalid(self):
        """Payload with non-string fileId is invalid."""
        payload = {
            "userId": "user-123",
            "fileId": 456,
            "structuredData": {"skills": ["Python"]},
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "fileId" in error

    def test_missing_structured_data_returns_invalid(self):
        """Payload without structuredData is invalid."""
        payload = {
            "userId": "user-123",
            "fileId": "file-456",
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "structuredData" in error

    def test_null_structured_data_returns_invalid(self):
        """Payload with None structuredData is invalid."""
        payload = {
            "userId": "user-123",
            "fileId": "file-456",
            "structuredData": None,
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "structuredData" in error

    def test_non_dict_structured_data_returns_invalid(self):
        """Payload with non-dict structuredData is invalid."""
        payload = {
            "userId": "user-123",
            "fileId": "file-456",
            "structuredData": ["not", "a", "dict"],
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is False
        assert "structuredData" in error

    def test_non_dict_payload_returns_invalid(self):
        """Non-dict payload is invalid."""
        valid, error = CVAnalysisService.validate_cv_processed_payload("not a dict")
        assert valid is False
        assert "not a dictionary" in error

    def test_valid_payload_with_extra_fields(self):
        """Extra fields in payload do not affect validation."""
        payload = {
            "userId": "user-123",
            "fileId": "file-456",
            "structuredData": {"skills": ["Python"]},
            "extraField": "ignored",
            "timestamp": 123456789,
        }
        valid, error = CVAnalysisService.validate_cv_processed_payload(payload)
        assert valid is True
        assert error is None


class TestEmptyStructuredDataProcessing:
    """Tests verifying that empty structured_data processes with degraded scores."""

    @pytest.fixture
    def service(self):
        from unittest.mock import MagicMock

        from src.cv_analysis.repository import AnalysisRepository
        from src.cv_analysis.config import CVAnalysisConfig
        from src.cv_analysis.llm_client import OpenAIChatClient

        client = MagicMock(spec=OpenAIChatClient)
        client.generate_json.return_value = {
            "hr_briefing": {
                "hire_recommendation": "reject",
                "recommendation_rationale": "CV has no content to evaluate.",
                "fit_score": None,
                "seniority_fit": None,
                "experience_fit": {"cv_years": None, "jd_required_years": None, "assessment": "unknown"},
                "layout": {
                    "quality_rating": "poor",
                    "missing_sections": ["contact_info", "summary", "skills", "experience", "education", "projects"],
                    "commentary": "CV has no content to evaluate.",
                },
                "top_strengths": [],
                "risk_flags": [
                    {
                        "code": "missing_section",
                        "severity": "critical",
                        "description": "Missing all standard CV sections",
                        "evidence": "",
                    },
                ],
                "interview_probes": [],
                "jd_gaps": [],
                "jd_weaknesses": [],
            },
            "competency_profile": {
                "primary_domain": None,
                "secondary_domains": [],
                "insufficient_evidence": True,
            },
            "evidence_references": [],
        }
        repository = AnalysisRepository()
        config = CVAnalysisConfig()
        return CVAnalysisService(client, repository, config)

    def test_empty_structured_data_layout_is_poor(self, service):
        """Empty structured_data results in hr_briefing.layout.quality_rating='poor'."""
        result = service._analyze_sync_v1(
            user_id="user-1",
            file_id="file-1",
            structured_data={},
        )
        assert result.hr_briefing is not None
        assert result.hr_briefing.layout.quality_rating == "poor"

    def test_empty_structured_data_confidence_below_half(self, service):
        """Empty structured_data results in confidence < 0.5."""
        result = service._analyze_sync_v1(
            user_id="user-1",
            file_id="file-1",
            structured_data={},
        )
        assert result.analysis_confidence < 0.5
