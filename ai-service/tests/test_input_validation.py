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
        from src.cv_analysis.groq_client import GroqLLMClient

        client = MagicMock(spec=GroqLLMClient)
        client.generate_json.return_value = {
            "ats_sub_scores": {"structure": 0, "readability": 0, "keyword_coverage": 0},
            "layout_evaluation": {
                "quality_rating": "poor",
                "section_ordering_assessment": "No sections found",
                "content_density_assessment": "No content",
                "whitespace_balance_assessment": "N/A",
                "information_hierarchy_assessment": "N/A",
                "commentary": "CV has no content to evaluate.",
            },
            "weaknesses": [],
            "improvement_suggestions": [
                {
                    "section_reference": "General",
                    "issue": "CV contains no content",
                    "recommendation": "Add content sections including summary, experience, skills, and education.",
                    "priority": 1,
                    "related_weakness_type": None,
                },
                {
                    "section_reference": "General",
                    "issue": "No sections detected",
                    "recommendation": "Structure your CV with clear section headers.",
                    "priority": 2,
                    "related_weakness_type": None,
                },
                {
                    "section_reference": "General",
                    "issue": "Missing all standard CV sections",
                    "recommendation": "Include contact info, summary, skills, experience, education, and projects.",
                    "priority": 3,
                    "related_weakness_type": None,
                },
            ],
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

    def test_empty_structured_data_ats_score_is_zero(self, service):
        """Empty structured_data results in ATS=0."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={},
        )
        assert result.ats_compatibility.overall_score == 0

    def test_empty_structured_data_layout_is_poor(self, service):
        """Empty structured_data results in layout quality_rating='poor'."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={},
        )
        assert result.layout_evaluation.quality_rating == "poor"

    def test_empty_structured_data_confidence_below_half(self, service):
        """Empty structured_data results in confidence < 0.5."""
        result = service.analyze_sync(
            user_id="user-1",
            file_id="file-1",
            structured_data={},
        )
        assert result.analysis_confidence < 0.5
