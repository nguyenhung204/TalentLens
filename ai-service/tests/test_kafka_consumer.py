"""Tests for AI Service Kafka consumer, producer, and idempotent store.

Validates:
- Idempotent store TTL-based tracking and cleanup
- Kafka consumer event routing and handling
- cv.uploaded event processing flow
- job_description.created event processing flow
- Duplicate event rejection (idempotent processing)
"""

import sys
import time
import json
from pathlib import Path
from unittest.mock import MagicMock, patch, PropertyMock
from dataclasses import dataclass, field

import pytest

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from infrastructure.idempotent_store import IdempotentStore
from messaging.consumer import AIKafkaConsumer
from messaging.producer import AIKafkaProducer
from messaging.delivery import RetryPolicy


# ============================================================
# IdempotentStore Tests
# ============================================================


class TestIdempotentStore:
    """Tests for the IdempotentStore TTL-based tracking."""

    def test_new_store_is_empty(self):
        """A new store should have zero entries."""
        store = IdempotentStore()
        assert store.size() == 0

    def test_mark_processed_adds_entry(self):
        """mark_processed should add the event_id to the store."""
        store = IdempotentStore()
        store.mark_processed("event-1")
        assert store.size() == 1
        assert store.contains("event-1") is True

    def test_contains_returns_false_for_unknown(self):
        """contains should return False for event IDs not in the store."""
        store = IdempotentStore()
        assert store.contains("unknown-event") is False

    def test_contains_returns_true_for_known(self):
        """contains should return True for previously marked event IDs."""
        store = IdempotentStore()
        store.mark_processed("event-123")
        assert store.contains("event-123") is True

    def test_multiple_events_tracked(self):
        """Multiple event IDs should be tracked independently."""
        store = IdempotentStore()
        store.mark_processed("event-1")
        store.mark_processed("event-2")
        store.mark_processed("event-3")
        assert store.size() == 3
        assert store.contains("event-1") is True
        assert store.contains("event-2") is True
        assert store.contains("event-3") is True

    def test_expired_entry_is_not_found(self):
        """An entry older than TTL should not be found by contains."""
        # Use a very short TTL
        store = IdempotentStore(ttl_seconds=0.1)
        store.mark_processed("event-old")

        # Wait for TTL to expire
        time.sleep(0.2)

        assert store.contains("event-old") is False

    def test_non_expired_entry_is_found(self):
        """An entry within TTL should still be found by contains."""
        store = IdempotentStore(ttl_seconds=10.0)
        store.mark_processed("event-fresh")
        assert store.contains("event-fresh") is True

    def test_cleanup_removes_expired_entries(self):
        """_cleanup_expired should remove entries older than TTL."""
        store = IdempotentStore(ttl_seconds=0.1)
        store.mark_processed("event-1")
        store.mark_processed("event-2")

        time.sleep(0.2)
        store._cleanup_expired()

        assert store.size() == 0

    def test_cleanup_keeps_fresh_entries(self):
        """_cleanup_expired should keep entries that are not expired."""
        store = IdempotentStore(ttl_seconds=10.0)
        store.mark_processed("event-1")
        store.mark_processed("event-2")

        store._cleanup_expired()

        assert store.size() == 2

    def test_start_and_stop(self):
        """start/stop should manage the cleanup thread lifecycle."""
        store = IdempotentStore(cleanup_interval_seconds=0.1)
        store.start()
        assert store._running is True
        assert store._cleanup_thread is not None
        store.stop()
        assert store._running is False

    def test_shutdown_alias(self):
        """shutdown should be an alias for stop."""
        store = IdempotentStore()
        store.start()
        store.shutdown()
        assert store._running is False

    def test_duplicate_mark_processed(self):
        """Marking the same event_id twice should update the timestamp."""
        store = IdempotentStore(ttl_seconds=10.0)
        store.mark_processed("event-1")
        time.sleep(0.01)
        store.mark_processed("event-1")
        # Should still be size 1 (same key)
        assert store.size() == 1
        assert store.contains("event-1") is True


# ============================================================
# AIKafkaConsumer Tests
# ============================================================


@dataclass
class FakeKafkaMessage:
    """Simulates a Kafka consumer record for testing."""
    topic: str
    value: dict
    headers: list = field(default_factory=list)
    offset: int = 0
    partition: int = 0


class TestAIKafkaConsumerEventRouting:
    """Tests for Kafka consumer event routing and idempotent handling."""

    @pytest.fixture
    def idempotent_store(self):
        return IdempotentStore()

    @pytest.fixture
    def mock_cv_extractor(self):
        mock = MagicMock()
        result = MagicMock()
        result.success = True
        result.structured_data = {"skills": ["python"], "experience": ["5y"], "education": ["BSc"]}
        mock.extract.return_value = result
        return mock

    @pytest.fixture
    def mock_jd_analyzer(self):
        mock = MagicMock()
        result = MagicMock()
        result.competencies = ["problem-solving", "teamwork"]
        result.required_skills = ["python", "docker"]
        mock.analyze.return_value = result
        return mock

    @pytest.fixture
    def mock_producer(self):
        return MagicMock()

    @pytest.fixture
    def consumer(self, idempotent_store, mock_cv_extractor, mock_jd_analyzer, mock_producer):
        return AIKafkaConsumer(
            brokers="localhost:9092",
            idempotent_store=idempotent_store,
            cv_extractor_service=mock_cv_extractor,
            jd_analyzer_service=mock_jd_analyzer,
            kafka_producer=mock_producer,
        )

    def test_process_cv_uploaded_event(self, consumer, mock_cv_extractor, mock_producer):
        """cv.uploaded event should trigger CV extraction and publish cv.processed."""
        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1", "fileId": "file-1", "minioPath": "users/user-1/cvs/file-1.pdf"},
            headers=[("event_id", b"evt-001")],
        )

        consumer._process_message(message)

        mock_cv_extractor.extract.assert_called_once_with(
            "user-1", "file-1", "users/user-1/cvs/file-1.pdf"
        )
        mock_producer.publish.assert_called_once()
        call_args = mock_producer.publish.call_args
        assert call_args.kwargs["topic"] == "cv.processed"
        assert call_args.kwargs["payload"]["userId"] == "user-1"
        assert call_args.kwargs["payload"]["fileId"] == "file-1"
        assert "structuredData" in call_args.kwargs["payload"]

    def test_process_job_description_created_event(
        self, consumer, mock_jd_analyzer, mock_producer
    ):
        """job_description.created event should trigger analysis and publish analyzed event."""
        message = FakeKafkaMessage(
            topic="job_description.created",
            value={"jdId": "jd-1", "text": "Senior Python developer...", "userId": "user-1"},
            headers=[("event_id", b"evt-002")],
        )

        consumer._process_message(message)

        mock_jd_analyzer.analyze.assert_called_once_with("jd-1", "Senior Python developer...")
        mock_producer.publish.assert_called_once()
        call_args = mock_producer.publish.call_args
        assert call_args.kwargs["topic"] == "job_description.analyzed"
        assert call_args.kwargs["payload"]["jdId"] == "jd-1"
        assert call_args.kwargs["payload"]["competencies"] == ["problem-solving", "teamwork"]
        assert call_args.kwargs["payload"]["skills"] == ["python", "docker"]

    def test_idempotent_processing_skips_duplicate(
        self, consumer, idempotent_store, mock_cv_extractor
    ):
        """A duplicate event_id should be skipped without processing."""
        # Pre-mark as processed
        idempotent_store.mark_processed("evt-dup")
        mock_consumer = MagicMock()
        consumer._consumer = mock_consumer

        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1", "fileId": "file-1", "minioPath": "path"},
            headers=[("event_id", b"evt-dup")],
        )

        consumer._process_message(message)

        # Should NOT have called the extractor
        mock_cv_extractor.extract.assert_not_called()
        # Must still commit so a prior commit-failure cannot stall the partition.
        mock_consumer.commit.assert_called_once()

    def test_marks_event_as_processed_after_success(
        self, consumer, idempotent_store, mock_cv_extractor
    ):
        """After successful processing, the event_id should be marked in the store."""
        mock_consumer = MagicMock()
        consumer._consumer = mock_consumer
        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1", "fileId": "file-1", "minioPath": "path"},
            headers=[("event_id", b"evt-new")],
        )

        consumer._process_message(message)

        assert idempotent_store.contains("evt-new") is True
        mock_consumer.commit.assert_called_once()

    def test_does_not_mark_on_unhandled_exception(
        self, consumer, idempotent_store, mock_cv_extractor
    ):
        """If an unhandled exception occurs, event should NOT be marked as processed."""
        # Simulate an unexpected error that bypasses the handler's try/except
        # by patching the handler itself to raise
        mock_consumer = MagicMock()
        consumer._consumer = mock_consumer
        with patch.object(consumer, '_handle_cv_uploaded', side_effect=RuntimeError("unexpected")):
            message = FakeKafkaMessage(
                topic="cv.uploaded",
                value={"userId": "user-1", "fileId": "file-1", "minioPath": "path"},
                headers=[("event_id", b"evt-fail")],
            )

            consumer._process_message(message)

            # Should NOT be marked (will be retried on next delivery)
            assert idempotent_store.contains("evt-fail") is False
            mock_consumer.commit.assert_not_called()

    def test_marks_processed_on_handled_extraction_failure(
        self, consumer, idempotent_store, mock_cv_extractor
    ):
        """If CV extraction fails gracefully (caught), event is marked as processed.

        This prevents infinite retry loops on permanently failing events
        (e.g., corrupt PDFs that will never succeed).
        """
        mock_cv_extractor.extract.side_effect = RuntimeError("extraction failed")

        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1", "fileId": "file-1", "minioPath": "path"},
            headers=[("event_id", b"evt-handled-fail")],
        )

        consumer._process_message(message)

        # IS marked as processed since the handler caught the error
        assert idempotent_store.contains("evt-handled-fail") is True

    def test_missing_event_id_header_skips_message(
        self, consumer, mock_cv_extractor
    ):
        """A message without event_id header should be skipped."""
        mock_consumer = MagicMock()
        consumer._consumer = mock_consumer
        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1", "fileId": "file-1", "minioPath": "path"},
            headers=[],  # No event_id header
        )

        consumer._process_message(message)

        mock_cv_extractor.extract.assert_not_called()
        # Advance past poison messages so the consumer cannot stall forever.
        mock_consumer.commit.assert_called_once()

    def test_cv_uploaded_missing_required_fields(
        self, consumer, mock_cv_extractor
    ):
        """cv.uploaded event with missing fields should not call extractor."""
        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1"},  # Missing fileId and minioPath
            headers=[("event_id", b"evt-incomplete")],
        )

        consumer._process_message(message)

        mock_cv_extractor.extract.assert_not_called()

    def test_jd_created_missing_required_fields(
        self, consumer, mock_jd_analyzer
    ):
        """job_description.created event with missing text should not call analyzer."""
        message = FakeKafkaMessage(
            topic="job_description.created",
            value={"jdId": "jd-1"},  # Missing text
            headers=[("event_id", b"evt-incomplete-jd")],
        )

        consumer._process_message(message)

        mock_jd_analyzer.analyze.assert_not_called()

    def test_cv_extraction_failure_result_skips_publish(
        self, consumer, mock_cv_extractor, mock_producer, idempotent_store
    ):
        """If CV extraction returns a failure result, cv.processed should not be published."""
        result = MagicMock()
        result.success = False
        result.error = "PDF corrupted"
        mock_cv_extractor.extract.return_value = result

        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1", "fileId": "file-1", "minioPath": "path"},
            headers=[("event_id", b"evt-bad-pdf")],
        )

        consumer._process_message(message)

        mock_producer.publish.assert_not_called()
        assert idempotent_store.contains("evt-bad-pdf") is True

    def test_no_cv_extractor_configured(self, idempotent_store, mock_producer):
        """If CVExtractorService is None, do not mark processed (infra retry)."""
        consumer = AIKafkaConsumer(
            brokers="localhost:9092",
            idempotent_store=idempotent_store,
            cv_extractor_service=None,
            jd_analyzer_service=None,
            kafka_producer=mock_producer,
        )

        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1", "fileId": "file-1", "minioPath": "path"},
            headers=[("event_id", b"evt-no-svc")],
        )

        consumer._process_message(message)
        assert idempotent_store.contains("evt-no-svc") is False
        mock_producer.publish.assert_not_called()

    def test_no_kafka_producer_configured(self, idempotent_store, mock_cv_extractor):
        """If Kafka producer is None, processing should log error after extraction."""
        consumer = AIKafkaConsumer(
            brokers="localhost:9092",
            idempotent_store=idempotent_store,
            cv_extractor_service=mock_cv_extractor,
            jd_analyzer_service=None,
            kafka_producer=None,
        )

        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={"userId": "user-1", "fileId": "file-1", "minioPath": "path"},
            headers=[("event_id", b"evt-no-prod")],
        )

        # Should not raise
        consumer._process_message(message)
        # Extraction should still be called
        mock_cv_extractor.extract.assert_called_once()

    def test_extract_event_id_from_bytes_header(self, consumer):
        """_extract_event_id should decode bytes header correctly."""
        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={},
            headers=[("event_id", b"abc-123-def")],
        )
        assert consumer._extract_event_id(message) == "abc-123-def"

    def test_extract_event_id_returns_none_if_missing(self, consumer):
        """_extract_event_id should return None if no event_id header."""
        message = FakeKafkaMessage(
            topic="cv.uploaded",
            value={},
            headers=[("other_header", b"value")],
        )
        assert consumer._extract_event_id(message) is None

    def test_start_and_stop_lifecycle(self, consumer):
        """start/stop should manage the consumer thread lifecycle."""
        with patch.object(consumer, '_consume_loop'):
            consumer.start()
            assert consumer._running is True
            consumer.stop()
            assert consumer._running is False


# ============================================================
# AIKafkaConsumer Generate Question Tests
# ============================================================


@pytest.mark.skip(
    reason="Question generation moved to the Temporal Workflow Service; AIKafkaConsumer no longer owns a generate_question topic or LLM dependency."
)
class TestAIKafkaConsumerGenerateQuestion:
    """Tests for Kafka consumer generate_question event handling."""

    @pytest.fixture
    def idempotent_store(self):
        return IdempotentStore()

    @pytest.fixture
    def mock_llm_service(self):
        mock = MagicMock()
        response = MagicMock()
        response.question_id = "q-123"
        response.question_text = "Tell me about your Python experience."
        response.topic = "technical"
        response.difficulty_level = "medium"
        mock.generate_question.return_value = response
        return mock

    @pytest.fixture
    def mock_producer(self):
        return MagicMock()

    @pytest.fixture
    def consumer(self, idempotent_store, mock_llm_service, mock_producer):
        return AIKafkaConsumer(
            brokers="localhost:9092",
            idempotent_store=idempotent_store,
            llm_service=mock_llm_service,
            kafka_producer=mock_producer,
        )

    def test_generate_question_event_calls_llm_service(
        self, consumer, mock_llm_service, mock_producer
    ):
        """generate_question event should trigger LLM question generation."""
        message = FakeKafkaMessage(
            topic="generate_question",
            value={
                "sessionId": "session-1",
                "languagePreference": "vi",
                "interviewPhase": "cv_discovery",
                "hasCv": True,
                "questionsAsked": 1,
                "conversationHistory": [
                    {"role": "interviewer", "text": "Tell me about your skills."},
                    {"role": "candidate", "text": "I have 5 years of Python experience."},
                ],
                "jobDescriptionText": "Senior Python developer",
                "competencies": ["python", "system-design"],
                "cvData": {
                    "skills": ["python", "docker"],
                    "experience": ["5 years at TechCo"],
                    "education": ["BSc Computer Science"],
                },
            },
            headers=[("event_id", b"evt-gen-001")],
        )

        consumer._process_message(message)

        mock_llm_service.generate_question.assert_called_once()
        call_kwargs = mock_llm_service.generate_question.call_args.kwargs
        assert call_kwargs["language_preference"] == "vi"
        assert call_kwargs["interview_phase"] == "cv_discovery"
        assert len(call_kwargs["conversation_history"]) == 2

    def test_generate_question_publishes_result(
        self, consumer, mock_producer
    ):
        """generate_question should publish question.generated event."""
        message = FakeKafkaMessage(
            topic="generate_question",
            value={
                "sessionId": "session-1",
                "languagePreference": "en",
                "interviewPhase": "structured",
                "hasCv": False,
                "questionsAsked": 3,
                "conversationHistory": [],
                "jobDescriptionText": "Backend developer",
                "competencies": [],
                "cvData": {},
            },
            headers=[("event_id", b"evt-gen-002")],
        )

        consumer._process_message(message)

        mock_producer.publish.assert_called_once()
        call_kwargs = mock_producer.publish.call_args.kwargs
        assert call_kwargs["topic"] == "question.generated"
        assert call_kwargs["payload"]["sessionId"] == "session-1"
        assert call_kwargs["payload"]["questionId"] == "q-123"
        assert call_kwargs["payload"]["questionText"] == "Tell me about your Python experience."
        assert call_kwargs["payload"]["languagePreference"] == "en"
        assert call_kwargs["key"] == "session-1"

    def test_generate_question_uses_flow_manager_for_phase(
        self, consumer, mock_llm_service
    ):
        """generate_question should use InterviewFlowManager to determine phase."""
        message = FakeKafkaMessage(
            topic="generate_question",
            value={
                "sessionId": "session-1",
                "languagePreference": "en",
                "interviewPhase": "warm_up",
                "hasCv": False,
                "questionsAsked": 0,
                "conversationHistory": [],
                "jobDescriptionText": "",
                "competencies": [],
                "cvData": {},
            },
            headers=[("event_id", b"evt-gen-003")],
        )

        consumer._process_message(message)

        # With hasCv=False and questionsAsked=0, flow manager returns "warm_up"
        call_kwargs = mock_llm_service.generate_question.call_args.kwargs
        assert call_kwargs["interview_phase"] == "warm_up"

    def test_generate_question_determines_cv_discovery_phase(
        self, consumer, mock_llm_service
    ):
        """When hasCv=True and questionsAsked=0, phase should be cv_discovery."""
        message = FakeKafkaMessage(
            topic="generate_question",
            value={
                "sessionId": "session-1",
                "languagePreference": "vi",
                "interviewPhase": "structured",
                "hasCv": True,
                "questionsAsked": 0,
                "conversationHistory": [],
                "jobDescriptionText": "",
                "competencies": [],
                "cvData": {},
            },
            headers=[("event_id", b"evt-gen-004")],
        )

        consumer._process_message(message)

        call_kwargs = mock_llm_service.generate_question.call_args.kwargs
        assert call_kwargs["interview_phase"] == "cv_discovery"

    def test_generate_question_missing_session_id(
        self, consumer, mock_llm_service
    ):
        """generate_question with missing sessionId should not call LLM service."""
        message = FakeKafkaMessage(
            topic="generate_question",
            value={
                "languagePreference": "en",
                "interviewPhase": "structured",
            },
            headers=[("event_id", b"evt-gen-005")],
        )

        consumer._process_message(message)

        mock_llm_service.generate_question.assert_not_called()

    def test_generate_question_no_llm_service_configured(
        self, idempotent_store, mock_producer
    ):
        """If LLM service is None, generate_question should log error."""
        consumer = AIKafkaConsumer(
            brokers="localhost:9092",
            idempotent_store=idempotent_store,
            llm_service=None,
            kafka_producer=mock_producer,
        )

        message = FakeKafkaMessage(
            topic="generate_question",
            value={
                "sessionId": "session-1",
                "languagePreference": "en",
                "interviewPhase": "structured",
                "hasCv": False,
                "questionsAsked": 0,
                "conversationHistory": [],
                "jobDescriptionText": "",
                "competencies": [],
                "cvData": {},
            },
            headers=[("event_id", b"evt-gen-006")],
        )

        consumer._process_message(message)
        mock_producer.publish.assert_not_called()

    def test_generate_question_defaults_language_to_english(
        self, consumer, mock_llm_service
    ):
        """When languagePreference is missing, it should default to 'en'."""
        message = FakeKafkaMessage(
            topic="generate_question",
            value={
                "sessionId": "session-1",
                "interviewPhase": "structured",
                "hasCv": False,
                "questionsAsked": 0,
                "conversationHistory": [],
                "jobDescriptionText": "",
                "competencies": [],
                "cvData": {},
            },
            headers=[("event_id", b"evt-gen-007")],
        )

        consumer._process_message(message)

        call_kwargs = mock_llm_service.generate_question.call_args.kwargs
        assert call_kwargs["language_preference"] == "en"

    def test_generate_question_llm_service_exception(
        self, consumer, mock_llm_service, mock_producer
    ):
        """If LLM service raises, should not publish and not crash."""
        mock_llm_service.generate_question.side_effect = RuntimeError("LLM timeout")

        message = FakeKafkaMessage(
            topic="generate_question",
            value={
                "sessionId": "session-1",
                "languagePreference": "en",
                "interviewPhase": "structured",
                "hasCv": False,
                "questionsAsked": 0,
                "conversationHistory": [],
                "jobDescriptionText": "",
                "competencies": [],
                "cvData": {},
            },
            headers=[("event_id", b"evt-gen-008")],
        )

        consumer._process_message(message)
        mock_producer.publish.assert_not_called()


# ============================================================
# AIKafkaProducer Tests
# ============================================================


class TestAIKafkaProducer:
    """Tests for the Kafka producer."""

    def test_publish_raises_when_not_started(self):
        """publish should raise RuntimeError if start() was not called."""
        producer = AIKafkaProducer(brokers="localhost:9092")
        with pytest.raises(RuntimeError, match="not started"):
            producer.publish("topic", {"key": "value"})

    @patch("messaging.producer.KafkaProducerClient")
    def test_publish_sends_message(self, MockKafkaProducer):
        """publish should send a message through the Kafka producer."""
        mock_instance = MagicMock()
        mock_future = MagicMock()
        mock_future.get.return_value = None
        mock_instance.send.return_value = mock_future
        MockKafkaProducer.return_value = mock_instance

        producer = AIKafkaProducer(brokers="localhost:9092")
        producer.start()
        producer.publish("test.topic", {"data": "value"}, key="key-1", event_id="evt-1")

        mock_instance.send.assert_called_once()
        call_kwargs = mock_instance.send.call_args.kwargs
        assert call_kwargs["topic"] == "test.topic"
        assert call_kwargs["key"] == "key-1"

    @patch("messaging.producer.KafkaProducerClient")
    def test_close_flushes_and_closes(self, MockKafkaProducer):
        """close should flush pending messages and close the connection."""
        mock_instance = MagicMock()
        MockKafkaProducer.return_value = mock_instance

        producer = AIKafkaProducer(brokers="localhost:9092")
        producer.start()
        producer.close()

        mock_instance.flush.assert_called()
        mock_instance.close.assert_called_once()

    @patch("messaging.producer.KafkaProducerClient")
    def test_shutdown_alias(self, MockKafkaProducer):
        """shutdown should be an alias for close."""
        mock_instance = MagicMock()
        MockKafkaProducer.return_value = mock_instance

        producer = AIKafkaProducer(brokers="localhost:9092")
        producer.start()
        producer.shutdown()

        mock_instance.close.assert_called_once()


# ============================================================
# AIKafkaConsumer CV Analysis Event Tests
# ============================================================


class TestAIKafkaConsumerCVAnalysis:
    """Tests for Kafka consumer cv.processed event handling and cv.analysis.completed publishing."""

    @pytest.fixture
    def idempotent_store(self):
        return IdempotentStore()

    @pytest.fixture
    def mock_producer(self):
        return MagicMock()

    @pytest.fixture
    def mock_cv_analysis_service(self):
        mock = MagicMock()
        # Build a mock AnalysisResult with required fields
        result = MagicMock()
        result.analysis_confidence = 0.85
        result.hr_briefing = MagicMock()
        result.hr_briefing.hire_recommendation = "interview"
        result.hr_briefing.fit_score = 72
        result.hr_briefing.risk_flags = [MagicMock(), MagicMock(), MagicMock()]  # 3 risk flags
        result.hr_briefing.interview_probes = [MagicMock(), MagicMock()]  # 2 probes
        result.hr_briefing.jd_weaknesses = [MagicMock()]  # 1 jd weakness
        result.job_match_report = MagicMock()
        result.job_match_report.overall_job_match_score = 65
        result.analysis_duration_ms = 1234
        mock.analyze_sync.return_value = result
        return mock

    @pytest.fixture
    def consumer(self, idempotent_store, mock_producer, mock_cv_analysis_service):
        return AIKafkaConsumer(
            brokers="localhost:9092",
            idempotent_store=idempotent_store,
            kafka_producer=mock_producer,
            cv_analysis_service=mock_cv_analysis_service,
        )

    def test_cv_processed_publishes_analysis_completed_event(
        self, consumer, mock_cv_analysis_service, mock_producer
    ):
        """cv.processed event should trigger analysis and publish cv.analysis.completed."""
        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": "user-1",
                "fileId": "file-1",
                "structuredData": {"skills": ["python"], "experience": ["5y"]},
            },
            headers=[("event_id", b"evt-cv-analysis-001")],
        )

        consumer._process_message(message)

        mock_cv_analysis_service.analyze_sync.assert_called_once_with(
            "user-1", "file-1", {"skills": ["python"], "experience": ["5y"]}
        )
        mock_producer.publish.assert_called_once()
        call_kwargs = mock_producer.publish.call_args.kwargs
        assert call_kwargs["topic"] == "cv.analysis.completed"
        assert call_kwargs["key"] == "file-1"
        payload = call_kwargs["payload"]
        assert payload["userId"] == "user-1"
        assert payload["fileId"] == "file-1"
        assert payload["analysisConfidence"] == 0.85
        assert payload["hireRecommendation"] == "interview"
        assert payload["fitScore"] == 72
        assert payload["jobMatchScore"] == 65
        assert payload["riskFlagCount"] == 3
        assert payload["probeCount"] == 2
        assert payload["jdWeaknessCount"] == 1
        assert payload["analysisDurationMs"] == 1234

    def test_cv_processed_publishes_null_job_match_when_no_jd(
        self, consumer, mock_cv_analysis_service, mock_producer
    ):
        """When no JD is available, jobMatchScore should be None."""
        result = mock_cv_analysis_service.analyze_sync.return_value
        result.job_match_report = None

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": "user-2",
                "fileId": "file-2",
                "structuredData": {"skills": ["java"]},
            },
            headers=[("event_id", b"evt-cv-analysis-002")],
        )

        consumer._process_message(message)

        call_kwargs = mock_producer.publish.call_args.kwargs
        assert call_kwargs["payload"]["jobMatchScore"] is None

    def test_cv_processed_no_producer_skips_publish(
        self, idempotent_store, mock_cv_analysis_service
    ):
        """If kafka_producer is None, analysis completes but no event is published."""
        consumer = AIKafkaConsumer(
            brokers="localhost:9092",
            idempotent_store=idempotent_store,
            kafka_producer=None,
            cv_analysis_service=mock_cv_analysis_service,
        )

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": "user-3",
                "fileId": "file-3",
                "structuredData": {"skills": ["go"]},
            },
            headers=[("event_id", b"evt-cv-analysis-003")],
        )

        # Should not raise
        consumer._process_message(message)
        mock_cv_analysis_service.analyze_sync.assert_called_once()


    def test_cv_processed_publishes_analysis_failed_on_exception(
        self, consumer, mock_cv_analysis_service, mock_producer
    ):
        """When analyze_sync raises, cv.analysis.failed event should be published."""
        mock_cv_analysis_service.analyze_sync.side_effect = RuntimeError(
            "Storage write failed"
        )
        mock_cv_analysis_service.last_failure_reason = "storage_error"

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": "user-fail",
                "fileId": "file-fail",
                "structuredData": {"skills": ["python"]},
            },
            headers=[("event_id", b"evt-cv-analysis-fail-001")],
        )

        consumer._process_message(message)

        mock_producer.publish.assert_called_once()
        call_kwargs = mock_producer.publish.call_args.kwargs
        assert call_kwargs["topic"] == "cv.analysis.failed"
        assert call_kwargs["key"] == "file-fail"
        payload = call_kwargs["payload"]
        assert payload["userId"] == "user-fail"
        assert payload["fileId"] == "file-fail"
        assert payload["error"] == "Storage write failed"
        assert payload["failureReason"] == "storage_error"

    def test_cv_processed_publishes_failed_with_llm_timeout_reason(
        self, consumer, mock_cv_analysis_service, mock_producer
    ):
        """failureReason should reflect llm_timeout from service."""
        mock_cv_analysis_service.analyze_sync.side_effect = TimeoutError(
            "LLM request timed out"
        )
        mock_cv_analysis_service.last_failure_reason = "llm_timeout"

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": "user-t",
                "fileId": "file-t",
                "structuredData": {"skills": ["java"]},
            },
            headers=[("event_id", b"evt-cv-analysis-fail-002")],
        )

        # A timeout is transient: first delivery is retried, not failed.
        consumer._consumer = MagicMock()
        assert consumer._process_message(message) is False
        mock_producer.publish.assert_not_called()

        # Once retries are exhausted the record is dead-lettered AND the
        # product still gets its final cv.analysis.failed event.
        consumer._settler.policy = RetryPolicy(1, 0.0, 0.0)
        assert consumer._process_message(message) is True
        mock_producer.publish_raw.assert_called_once()

        call_kwargs = mock_producer.publish.call_args.kwargs
        assert call_kwargs["topic"] == "cv.analysis.failed"
        assert call_kwargs["payload"]["failureReason"] == "llm_timeout"

    def test_cv_processed_publishes_failed_defaults_to_llm_error(
        self, consumer, mock_cv_analysis_service, mock_producer
    ):
        """When last_failure_reason is None, failureReason defaults to llm_error."""
        mock_cv_analysis_service.analyze_sync.side_effect = Exception("Unknown error")
        mock_cv_analysis_service.last_failure_reason = None

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": "user-x",
                "fileId": "file-x",
                "structuredData": {"skills": ["rust"]},
            },
            headers=[("event_id", b"evt-cv-analysis-fail-003")],
        )

        consumer._process_message(message)

        call_kwargs = mock_producer.publish.call_args.kwargs
        assert call_kwargs["payload"]["failureReason"] == "llm_error"

    def test_cv_processed_failed_no_producer_does_not_raise(
        self, idempotent_store, mock_cv_analysis_service
    ):
        """If kafka_producer is None, failure is handled gracefully without publish."""
        mock_cv_analysis_service.analyze_sync.side_effect = RuntimeError("fail")
        mock_cv_analysis_service.last_failure_reason = "storage_error"

        consumer = AIKafkaConsumer(
            brokers="localhost:9092",
            idempotent_store=idempotent_store,
            kafka_producer=None,
            cv_analysis_service=mock_cv_analysis_service,
        )

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": "user-np",
                "fileId": "file-np",
                "structuredData": {"skills": ["go"]},
            },
            headers=[("event_id", b"evt-cv-analysis-fail-004")],
        )

        # Should not raise
        consumer._process_message(message)

    def test_cv_processed_failed_with_llm_error_reason(
        self, consumer, mock_cv_analysis_service, mock_producer
    ):
        """failureReason should reflect llm_error from service."""
        mock_cv_analysis_service.analyze_sync.side_effect = RuntimeError(
            "HTTP 500 from Groq"
        )
        mock_cv_analysis_service.last_failure_reason = "llm_error"

        message = FakeKafkaMessage(
            topic="cv.processed",
            value={
                "userId": "user-le",
                "fileId": "file-le",
                "structuredData": {"experience": ["2 years python"]},
            },
            headers=[("event_id", b"evt-cv-analysis-fail-005")],
        )

        consumer._process_message(message)

        call_kwargs = mock_producer.publish.call_args.kwargs
        assert call_kwargs["topic"] == "cv.analysis.failed"
        payload = call_kwargs["payload"]
        assert payload["userId"] == "user-le"
        assert payload["fileId"] == "file-le"
        assert payload["error"] == "HTTP 500 from Groq"
        assert payload["failureReason"] == "llm_error"
