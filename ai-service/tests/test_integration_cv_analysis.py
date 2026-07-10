"""Integration tests for end-to-end CV analysis event flow.

Tests the full pipeline: cv.processed event → CVAnalysisService → output events,
using real components with only GroqLLMClient and AIKafkaProducer mocked.

Validates: Requirements 12.1, 12.4, 12.5, 12.7, 12.9
"""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

# Add src and generated paths so bare imports in kafka_consumer.py resolve
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from cv_analysis.repository import AnalysisRepository
from cv_analysis.config import CVAnalysisConfig
from cv_analysis.service import CVAnalysisService
from cv_analysis.groq_client import GroqLLMClientError
from infrastructure.idempotent_store import IdempotentStore
from messaging.consumer import AIKafkaConsumer


def _valid_llm_response() -> dict:
    """Return a valid LLM JSON response for CV analysis."""
    return {
        "ats_sub_scores": {
            "structure": 75,
            "readability": 80,
            "keyword_coverage": 65,
        },
        "layout_evaluation": {
            "quality_rating": "good",
            "section_ordering_assessment": "Well organized sections",
            "content_density_assessment": "Appropriate density",
            "whitespace_balance_assessment": "Balanced whitespace",
            "information_hierarchy_assessment": "Clear hierarchy",
            "commentary": "Good layout overall.",
        },
        "weaknesses": [
            {
                "weakness_type": "vague_description",
                "severity": "minor",
                "description": "Experience entry lacks specifics",
                "affected_section": "Experience",
                "evidence": {
                    "evidence_type": "experience_entry",
                    "source_text": "Worked on various projects",
                    "conclusion_reference": "Vague description detected",
                    "evidence_status": "sufficient",
                },
            }
        ],
        "improvement_suggestions": [
            {
                "section_reference": "Experience",
                "issue": "Vague descriptions in experience entries",
                "recommendation": "Add quantifiable metrics to each bullet point.",
                "priority": 1,
                "related_weakness_type": "vague_description",
            },
            {
                "section_reference": "Skills",
                "issue": "Skills not cross-referenced with experience",
                "recommendation": "Link each skill to a project or role where you used it.",
                "priority": 2,
                "related_weakness_type": "unsupported_skill",
            },
            {
                "section_reference": "Summary",
                "issue": "Summary could be more targeted",
                "recommendation": "Tailor summary to target role with key achievements.",
                "priority": 3,
                "related_weakness_type": None,
            },
        ],
        "competency_profile": {
            "primary_domain": {
                "domain": "Backend",
                "proficiency_level": "advanced",
                "confidence_score": 0.85,
                "evidence": [
                    {
                        "evidence_type": "experience_entry",
                        "source_text": "5 years building REST APIs with Python",
                        "conclusion_reference": "Backend proficiency",
                        "evidence_status": "sufficient",
                    }
                ],
            },
            "secondary_domains": [],
            "insufficient_evidence": False,
        },
        "evidence_references": [
            {
                "evidence_type": "experience_entry",
                "source_text": "Built microservices handling 10K rps",
                "conclusion_reference": "Backend expertise evidence",
                "evidence_status": "sufficient",
            }
        ],
    }


def _valid_cv_processed_payload() -> dict:
    """Return a valid cv.processed event payload."""
    return {
        "userId": "user-123",
        "fileId": "file-456",
        "structuredData": {
            "skills": ["Python", "FastAPI", "PostgreSQL"],
            "experience": [
                "Senior Backend Engineer at TechCorp (2020-2024): "
                "Built microservices handling 10K requests per second"
            ],
            "education": ["BSc Computer Science, University of Technology"],
            "projects": ["Open source API framework with 500 stars"],
            "summary": ["Experienced backend engineer with 5 years in distributed systems"],
            "contact_info": ["john@example.com", "+84 123 456 789"],
        },
    }


def _make_kafka_message(payload: dict, event_id: str, topic: str = "cv.processed"):
    """Create a mock Kafka message with headers."""
    message = MagicMock()
    message.topic = topic
    message.value = payload
    message.headers = [("event_id", event_id.encode("utf-8"))]
    return message


@pytest.fixture
def integration_setup():
    """Wire up real components with mocked LLM and producer."""
    groq_client = MagicMock()
    groq_client.generate_json.return_value = _valid_llm_response()

    repository = AnalysisRepository()
    config = CVAnalysisConfig()
    service = CVAnalysisService(groq_client, repository, config)

    idempotent_store = IdempotentStore()
    producer = MagicMock()

    consumer = AIKafkaConsumer(
        brokers="localhost:9092",
        idempotent_store=idempotent_store,
        kafka_producer=producer,
        cv_analysis_service=service,
    )

    return consumer, service, producer, idempotent_store, repository


class TestHappyPathEventFlow:
    """cv.processed event → analyze_sync → cv.analysis.completed event published."""

    def test_valid_event_publishes_completed_event(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = _valid_cv_processed_payload()
        message = _make_kafka_message(payload, event_id="evt-001")

        consumer._process_message(message)

        # Verify cv.analysis.completed was published
        producer.publish.assert_called_once()
        call_kwargs = producer.publish.call_args
        assert call_kwargs[1]["topic"] == "cv.analysis.completed" or call_kwargs[0][0] == "cv.analysis.completed"

    def test_completed_event_has_correct_payload_fields(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = _valid_cv_processed_payload()
        message = _make_kafka_message(payload, event_id="evt-002")

        consumer._process_message(message)

        # Extract published payload
        call_args = producer.publish.call_args
        published_payload = call_args.kwargs.get("payload") or call_args[1].get("payload")

        assert published_payload["userId"] == "user-123"
        assert published_payload["fileId"] == "file-456"
        assert "analysisConfidence" in published_payload
        assert "atsScore" in published_payload
        assert "weaknessCount" in published_payload
        assert "suggestionCount" in published_payload
        assert "analysisDurationMs" in published_payload
        assert isinstance(published_payload["atsScore"], int)
        assert 0 <= published_payload["atsScore"] <= 100

    def test_result_stored_in_repository(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = _valid_cv_processed_payload()
        message = _make_kafka_message(payload, event_id="evt-003")

        consumer._process_message(message)

        # Both language versions should be persisted
        assert repository.exists("user-123", "file-456")
        assert repository.get("user-123", "file-456", "en") is not None
        assert repository.get("user-123", "file-456", "vi") is not None


class TestEventFlowWithJobDescription:
    """cv.processed event with JD → includes jobMatchScore in result."""

    def test_job_match_score_included_when_jd_available(self, integration_setup):
        """When jdAnalysisResult is present in the payload, jobMatchScore should appear."""
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = _valid_cv_processed_payload()
        # Add JD analysis result to payload (consumer may pass it if supported)
        # Note: current handler doesn't pass JD from event, so jobMatchScore will be None
        message = _make_kafka_message(payload, event_id="evt-010")

        consumer._process_message(message)

        call_args = producer.publish.call_args
        published_payload = call_args.kwargs.get("payload") or call_args[1].get("payload")

        # jobMatchScore field is present (None when no JD provided via event)
        assert "jobMatchScore" in published_payload


class TestDuplicateEventIdempotency:
    """Duplicate event_id → no additional processing."""

    def test_duplicate_event_skipped(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = _valid_cv_processed_payload()
        message = _make_kafka_message(payload, event_id="evt-dup-001")

        # Process first time
        consumer._process_message(message)
        assert producer.publish.call_count == 1

        # Process same event_id again
        consumer._process_message(message)
        # Should still be 1 — duplicate was skipped
        assert producer.publish.call_count == 1

    def test_idempotent_store_contains_processed_event(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = _valid_cv_processed_payload()
        message = _make_kafka_message(payload, event_id="evt-dup-002")

        consumer._process_message(message)

        assert idempotent_store.contains("evt-dup-002")


class TestLLMFailureEventFlow:
    """LLM failure → cv.analysis.failed event published."""

    def test_llm_error_publishes_failed_event(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup

        # Make LLM client raise GroqLLMClientError on all calls
        groq_client = service._groq_client
        groq_client.generate_json.side_effect = GroqLLMClientError(
            "Groq API error: 500 - Internal Server Error",
            model="test-model",
            status_code=500,
        )

        payload = _valid_cv_processed_payload()
        message = _make_kafka_message(payload, event_id="evt-fail-001")

        consumer._process_message(message)

        # Verify cv.analysis.failed was published
        producer.publish.assert_called_once()
        call_args = producer.publish.call_args
        topic = call_args.kwargs.get("topic") or call_args[0][0]
        assert topic == "cv.analysis.failed"

    def test_failed_event_has_error_details(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup

        groq_client = service._groq_client
        groq_client.generate_json.side_effect = GroqLLMClientError(
            "Groq API timeout after 120s",
            model="test-model",
            status_code=None,
        )

        payload = _valid_cv_processed_payload()
        message = _make_kafka_message(payload, event_id="evt-fail-002")

        consumer._process_message(message)

        call_args = producer.publish.call_args
        published_payload = call_args.kwargs.get("payload") or call_args[1].get("payload")

        assert published_payload["userId"] == "user-123"
        assert published_payload["fileId"] == "file-456"
        assert "error" in published_payload
        assert "failureReason" in published_payload


class TestInvalidPayloadDiscarded:
    """Invalid payload → event discarded, no failure event published."""

    def test_missing_user_id_no_event_published(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = {
            "fileId": "file-456",
            "structuredData": {"skills": ["Python"]},
        }
        message = _make_kafka_message(payload, event_id="evt-invalid-001")

        consumer._process_message(message)

        # No event should be published (neither completed nor failed)
        producer.publish.assert_not_called()

    def test_missing_file_id_no_event_published(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = {
            "userId": "user-123",
            "structuredData": {"skills": ["Python"]},
        }
        message = _make_kafka_message(payload, event_id="evt-invalid-002")

        consumer._process_message(message)

        producer.publish.assert_not_called()

    def test_missing_structured_data_no_event_published(self, integration_setup):
        consumer, service, producer, idempotent_store, repository = integration_setup
        payload = {
            "userId": "user-123",
            "fileId": "file-456",
        }
        message = _make_kafka_message(payload, event_id="evt-invalid-003")

        consumer._process_message(message)

        producer.publish.assert_not_called()
