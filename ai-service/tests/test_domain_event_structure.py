"""Property tests for domain event structure validity (Property 12).

**Validates: Requirements 9.2**

Property 12: Domain Event Structure Validity
For any domain event published to the Message Broker, the event message SHALL contain
a non-empty event type, a valid timestamp, a non-empty source service identifier, and
a payload conforming to the schema defined for that event type. No required field SHALL
be missing or malformed.

Uses hypothesis to generate arbitrary payloads and verify that the Kafka producer always
constructs valid events with all required fields (event_id, source, timestamp, payload fields).
"""

from __future__ import annotations

import sys
import time
import uuid
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import pytest
from hypothesis import given, settings, assume
from hypothesis import strategies as st

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from messaging.producer import AIKafkaProducer


# ============================================================
# Custom Hypothesis Strategies for Domain Types
# ============================================================

# Strategy for non-empty strings (used for identifiers)
non_empty_text = st.text(
    alphabet=st.characters(whitelist_categories=("L", "N", "P", "S")),
    min_size=1,
    max_size=100,
).filter(lambda s: s.strip() != "")

# Strategy for UUIDs as strings
uuid_strategy = st.uuids().map(str)

# Strategy for user IDs
user_id_strategy = uuid_strategy

# Strategy for file IDs
file_id_strategy = uuid_strategy

# Strategy for JD IDs
jd_id_strategy = uuid_strategy

# Strategy for skills lists (non-empty)
skills_list_strategy = st.lists(
    non_empty_text,
    min_size=1,
    max_size=20,
)

# Strategy for competencies lists (non-empty)
competencies_list_strategy = st.lists(
    non_empty_text,
    min_size=1,
    max_size=15,
)

# Strategy for structured CV data (skills, experience, education)
structured_data_strategy = st.fixed_dictionaries({
    "skills": st.lists(non_empty_text, min_size=0, max_size=20),
    "experience": st.lists(non_empty_text, min_size=0, max_size=10),
    "education": st.lists(non_empty_text, min_size=0, max_size=5),
})

# Strategy for cv.processed event payloads
cv_processed_payload_strategy = st.fixed_dictionaries({
    "userId": user_id_strategy,
    "fileId": file_id_strategy,
    "structuredData": structured_data_strategy,
})

# Strategy for JDAnalysisResult with large descriptions (up to 5000 words)
# Custom strategy for improved shrinking speed on complex domain types
jd_description_strategy = st.text(
    alphabet=st.characters(whitelist_categories=("L", "N", "Zs")),
    min_size=10,
    max_size=30000,  # Approximates up to 5000 words
)

# Strategy for job_description.analyzed event payloads
jd_analyzed_payload_strategy = st.fixed_dictionaries({
    "jdId": jd_id_strategy,
    "competencies": competencies_list_strategy,
    "skills": skills_list_strategy,
})

# Combined strategy for any valid event payload
any_event_payload_strategy = st.one_of(
    cv_processed_payload_strategy.map(lambda p: ("cv.processed", p)),
    jd_analyzed_payload_strategy.map(lambda p: ("job_description.analyzed", p)),
)

# Strategy for arbitrary additional payload fields (testing that producer handles extra data)
arbitrary_payload_strategy = st.dictionaries(
    keys=st.text(
        alphabet=st.characters(whitelist_categories=("L", "N")),
        min_size=1,
        max_size=30,
    ).filter(lambda s: s not in ("event_id", "source", "timestamp")),
    values=st.one_of(
        st.text(max_size=200),
        st.integers(min_value=-1000000, max_value=1000000),
        st.floats(allow_nan=False, allow_infinity=False),
        st.booleans(),
        st.none(),
    ),
    min_size=1,
    max_size=10,
)


# ============================================================
# Helpers
# ============================================================


def create_producer_with_mock() -> tuple[AIKafkaProducer, MagicMock]:
    """Create an AIKafkaProducer with a mocked internal KafkaProducerClient.

    Returns the producer instance and the mock internal producer so tests
    can inspect what was sent.
    """
    producer = AIKafkaProducer(brokers="localhost:9092")
    mock_kafka_client = MagicMock()
    mock_future = MagicMock()
    mock_future.get.return_value = None
    mock_kafka_client.send.return_value = mock_future
    producer._producer = mock_kafka_client
    return producer, mock_kafka_client


def extract_sent_message(mock_kafka_client: MagicMock) -> dict[str, Any]:
    """Extract the message value that was sent through the mock producer."""
    call_kwargs = mock_kafka_client.send.call_args.kwargs
    return call_kwargs["value"]


def extract_sent_topic(mock_kafka_client: MagicMock) -> str:
    """Extract the topic that was sent to through the mock producer."""
    call_kwargs = mock_kafka_client.send.call_args.kwargs
    return call_kwargs["topic"]


def extract_sent_headers(mock_kafka_client: MagicMock) -> list:
    """Extract the headers that were sent through the mock producer."""
    call_kwargs = mock_kafka_client.send.call_args.kwargs
    return call_kwargs["headers"]


# ============================================================
# Property Tests
# ============================================================


class TestDomainEventStructureValidity:
    """Property 12: Domain Event Structure Validity.

    **Validates: Requirements 9.2**

    For any domain event published to the Message Broker, the event message
    SHALL contain a non-empty event type, a valid timestamp, a non-empty source
    service identifier, and a payload conforming to the schema defined for that
    event type. No required field SHALL be missing or malformed.
    """

    @given(payload=cv_processed_payload_strategy)
    @settings(max_examples=100)
    def test_cv_processed_event_has_all_required_fields(self, payload: dict[str, Any]):
        """For any cv.processed payload, the produced event SHALL contain
        event_id, source, timestamp, and all payload fields.

        **Validates: Requirements 9.2**
        """
        producer, mock_client = create_producer_with_mock()

        producer.publish(topic="cv.processed", payload=payload, key=payload["userId"])

        message = extract_sent_message(mock_client)

        # Required metadata fields
        assert "event_id" in message, "event_id missing from domain event"
        assert "source" in message, "source missing from domain event"
        assert "timestamp" in message, "timestamp missing from domain event"

        # event_id must be a valid UUID
        uuid.UUID(message["event_id"])  # Raises ValueError if not valid UUID

        # source must be non-empty
        assert isinstance(message["source"], str)
        assert len(message["source"]) > 0, "source must be non-empty"
        assert message["source"] == "ai-service"

        # timestamp must be a valid float (epoch time)
        assert isinstance(message["timestamp"], float)
        assert message["timestamp"] > 0, "timestamp must be positive"

        # Payload fields for cv.processed
        assert "userId" in message, "userId missing from cv.processed event"
        assert "fileId" in message, "fileId missing from cv.processed event"
        assert "structuredData" in message, "structuredData missing from cv.processed event"
        assert message["userId"] == payload["userId"]
        assert message["fileId"] == payload["fileId"]
        assert message["structuredData"] == payload["structuredData"]

    @given(payload=jd_analyzed_payload_strategy)
    @settings(max_examples=100)
    def test_jd_analyzed_event_has_all_required_fields(self, payload: dict[str, Any]):
        """For any job_description.analyzed payload, the produced event SHALL contain
        event_id, source, timestamp, and all payload fields.

        **Validates: Requirements 9.2**
        """
        producer, mock_client = create_producer_with_mock()

        producer.publish(
            topic="job_description.analyzed", payload=payload, key=payload["jdId"]
        )

        message = extract_sent_message(mock_client)

        # Required metadata fields
        assert "event_id" in message, "event_id missing from domain event"
        assert "source" in message, "source missing from domain event"
        assert "timestamp" in message, "timestamp missing from domain event"

        # event_id must be a valid UUID
        uuid.UUID(message["event_id"])

        # source must be non-empty
        assert isinstance(message["source"], str)
        assert len(message["source"]) > 0
        assert message["source"] == "ai-service"

        # timestamp must be a valid float (epoch time)
        assert isinstance(message["timestamp"], float)
        assert message["timestamp"] > 0

        # Payload fields for job_description.analyzed
        assert "jdId" in message, "jdId missing from job_description.analyzed event"
        assert "competencies" in message, "competencies missing from event"
        assert "skills" in message, "skills missing from event"
        assert message["jdId"] == payload["jdId"]
        assert message["competencies"] == payload["competencies"]
        assert message["skills"] == payload["skills"]

    @given(data=any_event_payload_strategy)
    @settings(max_examples=100)
    def test_any_event_type_always_has_metadata(self, data: tuple[str, dict[str, Any]]):
        """For any domain event type published by the AI Service, the event
        SHALL always contain event_id (UUID), source (non-empty), and timestamp (positive float).

        **Validates: Requirements 9.2**
        """
        topic, payload = data
        producer, mock_client = create_producer_with_mock()

        producer.publish(topic=topic, payload=payload)

        message = extract_sent_message(mock_client)

        # Structural requirements from Property 12
        assert "event_id" in message
        assert "source" in message
        assert "timestamp" in message

        # event_id is valid UUID format
        parsed_uuid = uuid.UUID(message["event_id"])
        assert str(parsed_uuid) == message["event_id"]

        # source is non-empty string
        assert isinstance(message["source"], str)
        assert message["source"].strip() != ""

        # timestamp is a valid positive float (epoch seconds)
        assert isinstance(message["timestamp"], float)
        assert message["timestamp"] > 0

    @given(payload=arbitrary_payload_strategy)
    @settings(max_examples=100)
    def test_arbitrary_payload_preserves_fields_alongside_metadata(
        self, payload: dict[str, Any]
    ):
        """For any arbitrary payload, the producer SHALL include all payload fields
        alongside the metadata fields without loss or corruption.

        **Validates: Requirements 9.2**
        """
        producer, mock_client = create_producer_with_mock()

        producer.publish(topic="test.topic", payload=payload)

        message = extract_sent_message(mock_client)

        # All original payload fields must be present
        for key, value in payload.items():
            assert key in message, f"Payload field '{key}' missing from event message"
            assert message[key] == value, f"Payload field '{key}' was corrupted"

        # Metadata must also be present
        assert "event_id" in message
        assert "source" in message
        assert "timestamp" in message

    @given(payload=cv_processed_payload_strategy, event_id=uuid_strategy)
    @settings(max_examples=50)
    def test_explicit_event_id_is_used(self, payload: dict[str, Any], event_id: str):
        """When an explicit event_id is provided, the producer SHALL use it
        instead of generating a new one.

        **Validates: Requirements 9.2**
        """
        producer, mock_client = create_producer_with_mock()

        producer.publish(topic="cv.processed", payload=payload, event_id=event_id)

        message = extract_sent_message(mock_client)

        assert message["event_id"] == event_id

    @given(payload=cv_processed_payload_strategy)
    @settings(max_examples=50)
    def test_timestamp_is_recent(self, payload: dict[str, Any]):
        """The timestamp in any published event SHALL be a recent epoch time
        (within the last 60 seconds of the test run), ensuring it reflects
        actual publication time.

        **Validates: Requirements 9.2**
        """
        producer, mock_client = create_producer_with_mock()

        before = time.time()
        producer.publish(topic="cv.processed", payload=payload)
        after = time.time()

        message = extract_sent_message(mock_client)

        # Timestamp should be between before and after the publish call
        assert before <= message["timestamp"] <= after

    @given(data=any_event_payload_strategy)
    @settings(max_examples=50)
    def test_kafka_headers_contain_event_metadata(self, data: tuple[str, dict[str, Any]]):
        """For any published event, Kafka headers SHALL include event_id and source
        for consumer-side routing without payload deserialization.

        **Validates: Requirements 9.2**
        """
        topic, payload = data
        producer, mock_client = create_producer_with_mock()

        producer.publish(topic=topic, payload=payload)

        headers = extract_sent_headers(mock_client)
        header_keys = [h[0] for h in headers]

        assert "event_id" in header_keys, "event_id header missing"
        assert "source" in header_keys, "source header missing"

        # Verify header values are bytes-encoded
        for key, value in headers:
            assert isinstance(value, bytes), f"Header '{key}' value should be bytes"

    @given(
        payload=st.fixed_dictionaries({
            "jdId": jd_id_strategy,
            "competencies": competencies_list_strategy,
            "skills": skills_list_strategy,
            "description": jd_description_strategy,
        })
    )
    @settings(max_examples=30)
    def test_large_jd_payload_preserves_structure(self, payload: dict[str, Any]):
        """For JD analysis results with large descriptions (up to 5000 words),
        the producer SHALL correctly include all fields without truncation.

        Custom strategy with constrained text generation improves shrinking speed
        when failures are found on complex payloads.

        **Validates: Requirements 9.2**
        """
        producer, mock_client = create_producer_with_mock()

        producer.publish(topic="job_description.analyzed", payload=payload, key=payload["jdId"])

        message = extract_sent_message(mock_client)

        # Metadata present
        assert "event_id" in message
        assert "source" in message
        assert "timestamp" in message

        # All payload fields preserved
        assert message["jdId"] == payload["jdId"]
        assert message["competencies"] == payload["competencies"]
        assert message["skills"] == payload["skills"]
        assert message["description"] == payload["description"]

    @given(payload=cv_processed_payload_strategy)
    @settings(max_examples=50)
    def test_topic_is_correctly_routed(self, payload: dict[str, Any]):
        """The event SHALL be sent to the exact topic specified in the publish call.

        **Validates: Requirements 9.2**
        """
        producer, mock_client = create_producer_with_mock()

        producer.publish(topic="cv.processed", payload=payload)

        sent_topic = extract_sent_topic(mock_client)
        assert sent_topic == "cv.processed"
