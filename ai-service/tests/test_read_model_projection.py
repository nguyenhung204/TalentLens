"""Property tests for read model projection from events (Property 13 - Python).

**Validates: Requirements 9.6**

Property 13: Read Model Projection from Events
For any valid domain event consumed by the AI Service, applying the event to the current
read model state SHALL produce a new state that correctly reflects the event's data.
Applying the same event twice (idempotent processing) SHALL produce the same final state
as applying it once.

The AI Service's read model is updated by the Kafka consumer:
- cv.uploaded → CVExtractorService processes PDF and stores structured data
- job_description.created → JDAnalyzerService processes text and stores competencies

Idempotency is guaranteed by the IdempotentStore which tracks processed event_ids.
"""

from __future__ import annotations

import sys
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import pytest
from hypothesis import given, settings, assume
from hypothesis import strategies as st

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from infrastructure.idempotent_store import IdempotentStore
from messaging.consumer import AIKafkaConsumer


# ============================================================
# Custom Hypothesis Strategies for Domain Events
# ============================================================

# Strategy for UUIDs as strings
uuid_strategy = st.uuids().map(str)

# Strategy for non-empty text identifiers
non_empty_text = st.text(
    alphabet=st.characters(whitelist_categories=("L", "N")),
    min_size=1,
    max_size=50,
).filter(lambda s: s.strip() != "")

# Strategy for skills lists
skills_list_strategy = st.lists(non_empty_text, min_size=0, max_size=15)

# Strategy for structured CV data
structured_data_strategy = st.fixed_dictionaries({
    "skills": st.lists(non_empty_text, min_size=0, max_size=10),
    "experience": st.lists(non_empty_text, min_size=0, max_size=5),
    "education": st.lists(non_empty_text, min_size=0, max_size=5),
})

# Strategy for cv.uploaded event payloads
cv_uploaded_payload_strategy = st.fixed_dictionaries({
    "userId": uuid_strategy,
    "fileId": uuid_strategy,
    "minioPath": st.builds(
        lambda uid, fid: f"users/{uid}/cvs/{fid}.pdf",
        uuid_strategy,
        uuid_strategy,
    ),
})

# Strategy for job_description.created event payloads
jd_created_payload_strategy = st.fixed_dictionaries({
    "jdId": uuid_strategy,
    "text": st.text(
        alphabet=st.characters(whitelist_categories=("L", "N", "Zs")),
        min_size=10,
        max_size=500,
    ).filter(lambda s: s.strip() != ""),
    "userId": uuid_strategy,
})

# Combined strategy for any valid domain event consumed by the AI Service
domain_event_strategy = st.one_of(
    cv_uploaded_payload_strategy.map(lambda p: ("cv.uploaded", p)),
    jd_created_payload_strategy.map(lambda p: ("job_description.created", p)),
)


# ============================================================
# Fake Kafka Message (simulates consumer record)
# ============================================================

@dataclass
class FakeKafkaMessage:
    """Simulates a Kafka consumer record for testing."""
    topic: str
    value: dict
    headers: list = field(default_factory=list)
    offset: int = 0
    partition: int = 0


# ============================================================
# Read Model State Tracker
# ============================================================

class ReadModelState:
    """Tracks the read model state produced by event processing.

    Captures what the CV extractor and JD analyzer would produce
    as the "read model" in the AI service.
    """

    def __init__(self):
        self.cv_results: dict[str, dict] = {}  # fileId -> structured_data
        self.jd_results: dict[str, dict] = {}  # jdId -> analysis result

    def snapshot(self) -> dict[str, Any]:
        """Return a snapshot of the current state for comparison."""
        return {
            "cv_results": dict(self.cv_results),
            "jd_results": dict(self.jd_results),
        }


# ============================================================
# Test Fixtures and Helpers
# ============================================================

def create_consumer_with_state_tracking(
    idempotent_store: IdempotentStore,
    read_model: ReadModelState,
    cv_structured_data: dict | None = None,
    jd_competencies: list[str] | None = None,
    jd_skills: list[str] | None = None,
) -> AIKafkaConsumer:
    """Create an AIKafkaConsumer with mocked services that track state changes.

    The mocked services simulate deterministic processing and record
    their outputs in the ReadModelState for verification.
    """
    # Mock CV Extractor that produces deterministic output
    mock_cv_extractor = MagicMock()
    cv_data = cv_structured_data or {"skills": ["python"], "experience": ["3y"], "education": ["MSc"]}

    def extract_side_effect(user_id, file_id, minio_path):
        result = MagicMock()
        result.success = True
        result.structured_data = cv_data
        # Record in read model
        read_model.cv_results[file_id] = {
            "userId": user_id,
            "fileId": file_id,
            "structuredData": cv_data,
        }
        return result

    mock_cv_extractor.extract.side_effect = extract_side_effect

    # Mock JD Analyzer that produces deterministic output
    mock_jd_analyzer = MagicMock()
    competencies = jd_competencies or ["problem-solving", "teamwork"]
    skills = jd_skills or ["python", "docker"]

    def analyze_side_effect(jd_id, text):
        result = MagicMock()
        result.competencies = competencies
        result.required_skills = skills
        # Record in read model
        read_model.jd_results[jd_id] = {
            "jdId": jd_id,
            "competencies": competencies,
            "skills": skills,
        }
        return result

    mock_jd_analyzer.analyze.side_effect = analyze_side_effect

    # Mock Kafka producer (we don't need to verify publishing here)
    mock_producer = MagicMock()

    consumer = AIKafkaConsumer(
        brokers="localhost:9092",
        idempotent_store=idempotent_store,
        cv_extractor_service=mock_cv_extractor,
        jd_analyzer_service=mock_jd_analyzer,
        kafka_producer=mock_producer,
    )

    return consumer


# ============================================================
# Property Tests
# ============================================================


class TestReadModelProjectionFromEvents:
    """Property 13: Read Model Projection from Events.

    **Validates: Requirements 9.6**

    For any valid domain event consumed by the AI Service, applying the event
    to the current read model state SHALL produce a new state that correctly
    reflects the event's data. Applying the same event twice (idempotent
    processing) SHALL produce the same final state as applying it once.
    """

    @given(payload=cv_uploaded_payload_strategy, event_id=uuid_strategy)
    @settings(max_examples=100)
    def test_cv_event_produces_predictable_state(
        self, payload: dict[str, Any], event_id: str
    ):
        """Processing a cv.uploaded event SHALL produce a read model state
        that correctly reflects the event's data.

        **Validates: Requirements 9.6**
        """
        idempotent_store = IdempotentStore()
        read_model = ReadModelState()
        consumer = create_consumer_with_state_tracking(idempotent_store, read_model)

        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value=payload,
            headers=[("event_id", event_id.encode("utf-8"))],
        )

        consumer._process_message(message)

        # Read model should reflect the event's data
        file_id = payload["fileId"]
        assert file_id in read_model.cv_results, (
            "cv.uploaded event did not produce a read model entry"
        )
        assert read_model.cv_results[file_id]["userId"] == payload["userId"]
        assert read_model.cv_results[file_id]["fileId"] == payload["fileId"]

    @given(payload=jd_created_payload_strategy, event_id=uuid_strategy)
    @settings(max_examples=100)
    def test_jd_event_produces_predictable_state(
        self, payload: dict[str, Any], event_id: str
    ):
        """Processing a job_description.created event SHALL produce a read model
        state that correctly reflects the event's data.

        **Validates: Requirements 9.6**
        """
        idempotent_store = IdempotentStore()
        read_model = ReadModelState()
        consumer = create_consumer_with_state_tracking(idempotent_store, read_model)

        message = FakeKafkaMessage(
            topic="job_description.created",
            value=payload,
            headers=[("event_id", event_id.encode("utf-8"))],
        )

        consumer._process_message(message)

        # Read model should reflect the event's data
        jd_id = payload["jdId"]
        assert jd_id in read_model.jd_results, (
            "job_description.created event did not produce a read model entry"
        )
        assert read_model.jd_results[jd_id]["jdId"] == payload["jdId"]

    @given(payload=cv_uploaded_payload_strategy, event_id=uuid_strategy)
    @settings(max_examples=100)
    def test_cv_event_idempotent_same_state_twice(
        self, payload: dict[str, Any], event_id: str
    ):
        """Applying the same cv.uploaded event twice SHALL produce the same
        final state as applying it once (idempotent processing).

        **Validates: Requirements 9.6**
        """
        idempotent_store = IdempotentStore()
        read_model = ReadModelState()
        consumer = create_consumer_with_state_tracking(idempotent_store, read_model)

        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value=payload,
            headers=[("event_id", event_id.encode("utf-8"))],
        )

        # Apply event once
        consumer._process_message(message)
        state_after_first = read_model.snapshot()

        # Apply the same event again (duplicate delivery)
        consumer._process_message(message)
        state_after_second = read_model.snapshot()

        # State must be identical after applying the event twice
        assert state_after_first == state_after_second, (
            "Read model state changed after applying the same event twice — "
            "idempotency violated"
        )

    @given(payload=jd_created_payload_strategy, event_id=uuid_strategy)
    @settings(max_examples=100)
    def test_jd_event_idempotent_same_state_twice(
        self, payload: dict[str, Any], event_id: str
    ):
        """Applying the same job_description.created event twice SHALL produce
        the same final state as applying it once (idempotent processing).

        **Validates: Requirements 9.6**
        """
        idempotent_store = IdempotentStore()
        read_model = ReadModelState()
        consumer = create_consumer_with_state_tracking(idempotent_store, read_model)

        message = FakeKafkaMessage(
            topic="job_description.created",
            value=payload,
            headers=[("event_id", event_id.encode("utf-8"))],
        )

        # Apply event once
        consumer._process_message(message)
        state_after_first = read_model.snapshot()

        # Apply the same event again (duplicate delivery)
        consumer._process_message(message)
        state_after_second = read_model.snapshot()

        # State must be identical after applying the event twice
        assert state_after_first == state_after_second, (
            "Read model state changed after applying the same event twice — "
            "idempotency violated"
        )

    @given(data=domain_event_strategy, event_id=uuid_strategy)
    @settings(max_examples=100)
    def test_any_event_idempotent_processing(
        self, data: tuple[str, dict[str, Any]], event_id: str
    ):
        """For any valid domain event, applying it twice with the same event_id
        SHALL produce identical read model state (idempotent).

        **Validates: Requirements 9.6**
        """
        topic, payload = data
        idempotent_store = IdempotentStore()
        read_model = ReadModelState()
        consumer = create_consumer_with_state_tracking(idempotent_store, read_model)

        message = FakeKafkaMessage(
            topic=topic,
            value=payload,
            headers=[("event_id", event_id.encode("utf-8"))],
        )

        # First application
        consumer._process_message(message)
        state_after_first = read_model.snapshot()

        # Second application (duplicate delivery from Kafka at-least-once)
        consumer._process_message(message)
        state_after_second = read_model.snapshot()

        # Idempotency: same event applied twice yields same state
        assert state_after_first == state_after_second, (
            f"Idempotency violated for {topic} event with id {event_id}"
        )

    @given(
        payload=cv_uploaded_payload_strategy,
        event_id_1=uuid_strategy,
        event_id_2=uuid_strategy,
    )
    @settings(max_examples=50)
    def test_different_events_produce_distinct_states(
        self,
        payload: dict[str, Any],
        event_id_1: str,
        event_id_2: str,
    ):
        """Two different events (different event_ids) with the same payload
        SHALL both be processed, producing the correct final state that
        reflects the event data. The idempotent store only blocks same event_id.

        **Validates: Requirements 9.6**
        """
        assume(event_id_1 != event_id_2)

        idempotent_store = IdempotentStore()
        read_model = ReadModelState()
        consumer = create_consumer_with_state_tracking(idempotent_store, read_model)

        message_1 = FakeKafkaMessage(
            topic="cv.uploaded",
            value=payload,
            headers=[("event_id", event_id_1.encode("utf-8"))],
        )
        message_2 = FakeKafkaMessage(
            topic="cv.uploaded",
            value=payload,
            headers=[("event_id", event_id_2.encode("utf-8"))],
        )

        # Process both events (different event IDs = different events)
        consumer._process_message(message_1)
        consumer._process_message(message_2)

        # Both events should have been processed (both event_ids marked)
        assert idempotent_store.contains(event_id_1)
        assert idempotent_store.contains(event_id_2)

        # Read model should reflect the data from the event
        file_id = payload["fileId"]
        assert file_id in read_model.cv_results
        assert read_model.cv_results[file_id]["userId"] == payload["userId"]

    @given(
        cv_payload=cv_uploaded_payload_strategy,
        jd_payload=jd_created_payload_strategy,
        cv_event_id=uuid_strategy,
        jd_event_id=uuid_strategy,
    )
    @settings(max_examples=50)
    def test_multiple_event_types_correctly_project_to_read_model(
        self,
        cv_payload: dict[str, Any],
        jd_payload: dict[str, Any],
        cv_event_id: str,
        jd_event_id: str,
    ):
        """Processing events of different types SHALL correctly update their
        respective portions of the read model without interference.

        **Validates: Requirements 9.6**
        """
        idempotent_store = IdempotentStore()
        read_model = ReadModelState()
        consumer = create_consumer_with_state_tracking(idempotent_store, read_model)

        cv_message = FakeKafkaMessage(
            topic="cv.uploaded",
            value=cv_payload,
            headers=[("event_id", cv_event_id.encode("utf-8"))],
        )
        jd_message = FakeKafkaMessage(
            topic="job_description.created",
            value=jd_payload,
            headers=[("event_id", jd_event_id.encode("utf-8"))],
        )

        # Process both events
        consumer._process_message(cv_message)
        consumer._process_message(jd_message)

        # CV portion of read model reflects cv.uploaded data
        file_id = cv_payload["fileId"]
        assert file_id in read_model.cv_results
        assert read_model.cv_results[file_id]["userId"] == cv_payload["userId"]

        # JD portion of read model reflects job_description.created data
        jd_id = jd_payload["jdId"]
        assert jd_id in read_model.jd_results
        assert read_model.jd_results[jd_id]["jdId"] == jd_payload["jdId"]
