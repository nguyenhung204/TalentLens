"""Property-based tests for idempotent event processing (Property 26).

**Validates: Requirements 12.9, 16.6**

Property 26: For any cv.processed event with a given event_id, processing the
event a second time SHALL produce no additional Analysis_Result and no additional
Kafka events.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from pathlib import Path
from unittest.mock import MagicMock

from hypothesis import given, settings
from hypothesis import strategies as st

# Add src and generated paths so bare imports in kafka_consumer.py resolve
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from infrastructure.idempotent_store import IdempotentStore
from messaging.consumer import AIKafkaConsumer


@dataclass
class FakeKafkaMessage:
    """Simulates a Kafka consumer record for testing."""

    topic: str
    value: dict
    headers: list = field(default_factory=list)
    offset: int = 0
    partition: int = 0


# --- Strategies ---

# Event IDs: non-empty strings simulating UUIDs or random identifiers
event_id_strategy = st.text(
    alphabet=st.characters(whitelist_categories=("L", "N"), whitelist_characters="-_"),
    min_size=1,
    max_size=64,
)

# User and file IDs
identifier_strategy = st.text(
    alphabet=st.characters(whitelist_categories=("L", "N"), whitelist_characters="-_"),
    min_size=1,
    max_size=50,
)


def _make_consumer_with_mocks() -> tuple[AIKafkaConsumer, MagicMock, MagicMock]:
    """Create an AIKafkaConsumer with mocked analysis service and producer."""
    idempotent_store = IdempotentStore()
    mock_cv_analysis_service = MagicMock()
    mock_producer = MagicMock()

    # Build a mock AnalysisResult
    result = MagicMock()
    result.analysis_confidence = 0.85
    result.hr_briefing = MagicMock()
    result.hr_briefing.hire_recommendation = "interview"
    result.hr_briefing.fit_score = 72
    result.hr_briefing.risk_flags = [MagicMock()]
    result.hr_briefing.interview_probes = [MagicMock(), MagicMock()]
    result.hr_briefing.jd_weaknesses = []
    result.job_match_report = None
    result.analysis_duration_ms = 500
    mock_cv_analysis_service.analyze_sync.return_value = result

    consumer = AIKafkaConsumer(
        brokers="localhost:9092",
        idempotent_store=idempotent_store,
        kafka_producer=mock_producer,
        cv_analysis_service=mock_cv_analysis_service,
    )

    return consumer, mock_cv_analysis_service, mock_producer


class TestPropertyIdempotentEventProcessing:
    """Property 26: Idempotent event processing.

    For any cv.processed event with a given event_id, processing the event a
    second time SHALL produce no additional Analysis_Result and no additional
    Kafka events.

    **Validates: Requirements 12.9, 16.6**
    """

    @given(
        event_id=event_id_strategy,
        user_id=identifier_strategy,
        file_id=identifier_strategy,
    )
    @settings(max_examples=100)
    def test_duplicate_event_id_produces_no_additional_analysis(
        self,
        event_id: str,
        user_id: str,
        file_id: str,
    ):
        """Processing the same event_id twice calls analyze_sync exactly once."""
        consumer, mock_service, mock_producer = _make_consumer_with_mocks()

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": user_id,
                "fileId": file_id,
                "structuredData": {"skills": ["python"], "experience": ["5 years"]},
            },
            headers=[("event_id", event_id.encode("utf-8"))],
        )

        # First processing — should trigger analysis
        consumer._process_message(message)
        assert mock_service.analyze_sync.call_count == 1

        # Second processing with same event_id — should be skipped
        consumer._process_message(message)
        assert mock_service.analyze_sync.call_count == 1  # Still 1, not 2

    @given(
        event_id=event_id_strategy,
        user_id=identifier_strategy,
        file_id=identifier_strategy,
    )
    @settings(max_examples=100)
    def test_duplicate_event_id_produces_no_additional_kafka_events(
        self,
        event_id: str,
        user_id: str,
        file_id: str,
    ):
        """Processing the same event_id twice publishes exactly one Kafka event."""
        consumer, mock_service, mock_producer = _make_consumer_with_mocks()

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": user_id,
                "fileId": file_id,
                "structuredData": {"skills": ["python"], "experience": ["5 years"]},
            },
            headers=[("event_id", event_id.encode("utf-8"))],
        )

        # First processing — should publish cv.analysis.completed
        consumer._process_message(message)
        first_publish_count = mock_producer.publish.call_count
        assert first_publish_count == 1

        # Second processing with same event_id — no additional publish
        consumer._process_message(message)
        assert mock_producer.publish.call_count == first_publish_count  # Still 1

    @given(
        event_id=event_id_strategy,
        user_id=identifier_strategy,
        file_id=identifier_strategy,
        repeat_count=st.integers(min_value=2, max_value=5),
    )
    @settings(max_examples=100)
    def test_multiple_duplicate_deliveries_produce_single_result(
        self,
        event_id: str,
        user_id: str,
        file_id: str,
        repeat_count: int,
    ):
        """Processing the same event N times still produces exactly one analysis and one event."""
        consumer, mock_service, mock_producer = _make_consumer_with_mocks()

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": user_id,
                "fileId": file_id,
                "structuredData": {"skills": ["python"], "experience": ["5 years"]},
            },
            headers=[("event_id", event_id.encode("utf-8"))],
        )

        # Process the same message multiple times
        for _ in range(repeat_count):
            consumer._process_message(message)

        # Only one analysis and one publish regardless of delivery count
        assert mock_service.analyze_sync.call_count == 1
        assert mock_producer.publish.call_count == 1
