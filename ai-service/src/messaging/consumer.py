"""Kafka consumer for the AI Service.

Subscribes to cv.uploaded, job_description.created, cv.processed, and cv.jd_match.requested topics,
processes events with idempotent handling, and publishes results.

Consumer group: ai-service-consumer
Topics: cv.uploaded, job_description.created, cv.processed, cv.jd_match.requested

Event flow:
    - cv.uploaded → download PDF from MinIO → extract text → publish cv.processed
    - job_description.created → analyze text → publish job_description.analyzed
    - cv.processed → validate payload → trigger CV analysis → publish cv.analysis.completed
    - cv.jd_match.requested → match CV to JD → publish cv.jd_match.completed

Delivery guarantees:
    - max_poll_records=1 and an explicit per-message offset commit, so a commit
      after one success can never also commit later (unprocessed) records.
    - A handler failure seeks the partition back to the failed offset and
      retries with exponential backoff; after KAFKA_MAX_HANDLER_ATTEMPTS the
      record goes to ``<topic>.dlq`` (or is logged in full if that publish
      fails) and only then is its offset committed.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from typing import Any, Optional

from kafka import KafkaConsumer as KafkaConsumerClient
from kafka.errors import KafkaError
from kafka.structs import OffsetAndMetadata, TopicPartition

from infrastructure.idempotent_store import IdempotentStore
from messaging.handlers import (
    handle_cv_processed_for_analysis,
    handle_cv_uploaded,
    handle_jd_match_requested,
    handle_job_description_created,
)
from infrastructure.observability import extract_context_from_kafka_headers, start_span
from messaging.serialization import JsonValueDeserializer

logger = logging.getLogger(__name__)

# Topics to subscribe to
TOPICS = ["cv.uploaded", "job_description.created", "job_description.updated", "cv.processed", "cv.jd_match.requested"]

# Consumer group ID
CONSUMER_GROUP_ID = "ai-service-consumer"

DLQ_SUFFIX = ".dlq"
MAX_HANDLER_ATTEMPTS = max(1, int(os.environ.get("KAFKA_MAX_HANDLER_ATTEMPTS", "5")))
RETRY_BACKOFF_BASE_SECONDS = float(os.environ.get("KAFKA_RETRY_BACKOFF_SECONDS", "2"))
RETRY_BACKOFF_MAX_SECONDS = float(os.environ.get("KAFKA_RETRY_BACKOFF_MAX_SECONDS", "60"))
# CV analysis / JD match handlers make several LLM calls (minutes under Groq
# rate limits). Must exceed worst-case handler time + retry backoff or the
# broker evicts the consumer mid-job and the record is redelivered elsewhere.
MAX_POLL_INTERVAL_MS = int(os.environ.get("KAFKA_MAX_POLL_INTERVAL_MS", str(15 * 60 * 1000)))
MAX_POLL_RECORDS = max(1, int(os.environ.get("KAFKA_MAX_POLL_RECORDS", "1")))


def _offset_and_metadata(offset: int) -> OffsetAndMetadata:
    # kafka-python >= 2.1 added leader_epoch; 2.0.x takes (offset, metadata).
    if len(getattr(OffsetAndMetadata, "_fields", ())) >= 3:
        return OffsetAndMetadata(offset, None, -1)
    return OffsetAndMetadata(offset, None)  # type: ignore[call-arg]


class AIKafkaConsumer:
    """Kafka consumer for the AI Service.

    Handles cv.uploaded and job_description.created events with
    idempotent processing to handle Kafka's at-least-once delivery.

    The consumer runs in a background thread and delegates event
    processing to registered handler methods.
    """

    def __init__(
        self,
        brokers: str = "kafka:9092",
        group_id: str = CONSUMER_GROUP_ID,
        topics: Optional[list[str]] = None,
        idempotent_store: Optional[IdempotentStore] = None,
        cv_extractor_service: Any = None,
        jd_analyzer_service: Any = None,
        kafka_producer: Any = None,
        cv_analysis_service: Any = None,
    ) -> None:
        """Initialize the Kafka consumer.

        Args:
            brokers: Comma-separated list of Kafka broker addresses.
            group_id: Kafka consumer group ID.
            topics: List of topics to subscribe to.
            idempotent_store: Store for tracking processed event IDs.
            cv_extractor_service: Service for extracting text from CVs.
            jd_analyzer_service: Service for analyzing job descriptions.
            kafka_producer: Producer for publishing result events.
            cv_analysis_service: Service for CV analysis orchestration.
        """
        self._brokers = brokers
        self._group_id = group_id
        self._topics = topics or TOPICS
        self._idempotent_store = idempotent_store or IdempotentStore()
        self._cv_extractor_service = cv_extractor_service
        self._jd_analyzer_service = jd_analyzer_service
        self._kafka_producer = kafka_producer
        self._cv_analysis_service = cv_analysis_service
        self._consumer: Optional[KafkaConsumerClient] = None
        self._thread: Optional[threading.Thread] = None
        self._running = False
        self._stop_event = threading.Event()
        # (topic, partition, offset) -> failed attempts; only the record at the
        # head of a rewound partition can be here, so this stays tiny.
        self._attempts: dict[tuple[str, int, int], int] = {}
        self._retry_backoff = 0.0

    def start(self) -> None:
        """Start the Kafka consumer in a background thread."""
        if self._running:
            return

        self._idempotent_store.start()
        self._running = True
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._consume_loop,
            daemon=True,
            name="kafka-consumer-ai-service",
        )
        self._thread.start()
        logger.info(
            f"AI Service Kafka consumer started (group={self._group_id}, topics={self._topics})"
        )

    def stop(self) -> None:
        """Stop the Kafka consumer and background thread."""
        self._running = False
        self._stop_event.set()
        if self._consumer:
            self._consumer.close()
            self._consumer = None
        if self._thread:
            self._thread.join(timeout=10.0)
            self._thread = None
        self._idempotent_store.stop()
        logger.info("AI Service Kafka consumer stopped")

    def shutdown(self) -> None:
        """Alias for stop() to match ServiceRegistry shutdown convention."""
        self.stop()

    def _create_consumer(self) -> KafkaConsumerClient:
        """Create and configure the KafkaConsumer instance."""
        broker_list = [b.strip() for b in self._brokers.split(",")]
        return KafkaConsumerClient(
            *self._topics,
            bootstrap_servers=broker_list,
            group_id=self._group_id,
            auto_offset_reset="earliest",
            # Manual commit after successful handling so failed infra retries redeliver.
            enable_auto_commit=False,
            value_deserializer=JsonValueDeserializer(),
            consumer_timeout_ms=1000,
            max_poll_records=MAX_POLL_RECORDS,
            max_poll_interval_ms=MAX_POLL_INTERVAL_MS,
        )

    def _consume_loop(self) -> None:
        """Main consumption loop running in background thread."""
        while self._running:
            try:
                self._consumer = self._create_consumer()
                logger.info(f"Kafka consumer connected to topics: {self._topics}")

                while self._running:
                    # Poll for messages (with timeout for shutdown responsiveness)
                    message_batch = self._consumer.poll(timeout_ms=1000)
                    for topic_partition, messages in message_batch.items():
                        for message in messages:
                            if not self._running:
                                break
                            if not self._process_message(message):
                                # Partition rewound to the failed record; the
                                # rest of this batch is re-fetched after it.
                                # Interruptible so shutdown is not held up.
                                self._stop_event.wait(self._retry_backoff)
                                break

            except KafkaError as e:
                logger.error(f"Kafka consumer error: {e}")
                if self._running:
                    # Reconnect after a delay
                    time.sleep(5)
            except Exception as e:
                logger.error(f"Unexpected error in Kafka consumer: {e}", exc_info=True)
                if self._running:
                    time.sleep(5)
            finally:
                if self._consumer:
                    try:
                        self._consumer.close()
                    except Exception:
                        pass
                    self._consumer = None

    @staticmethod
    def _record_position(message: Any) -> tuple[str, int, int] | None:
        topic = getattr(message, "topic", None)
        partition = getattr(message, "partition", None)
        offset = getattr(message, "offset", None)
        if not isinstance(topic, str) or not isinstance(partition, int) or not isinstance(offset, int):
            return None
        return topic, partition, offset

    def _commit_offset(self, reason: str, message: Any = None) -> None:
        """Commit exactly past ``message`` (never the whole polled batch).

        Skip paths (missing event_id / already-processed) must still commit,
        otherwise a mark_processed-without-commit race leaves the partition
        stuck redelivering the same record forever.
        """
        if self._consumer is None:
            return
        position = self._record_position(message) if message is not None else None
        try:
            if position is None:
                self._consumer.commit()
            else:
                topic, partition, offset = position
                self._consumer.commit(
                    {TopicPartition(topic, partition): _offset_and_metadata(offset + 1)}
                )
        except Exception as commit_err:
            logger.warning("Kafka commit failed (%s): %s", reason, commit_err)

    def _retry_backoff_seconds(self, attempt: int) -> float:
        return min(
            RETRY_BACKOFF_MAX_SECONDS,
            RETRY_BACKOFF_BASE_SECONDS * (2 ** max(0, attempt - 1)),
        )

    def _handle_failure(self, message: Any, event_id: str, error: Exception) -> bool:
        """Rewind for retry, or dead-letter after MAX_HANDLER_ATTEMPTS.

        Returns True when the record is settled (dead-lettered + committed),
        False when the partition was rewound for another attempt.
        """
        position = self._record_position(message)
        key = position or (str(getattr(message, "topic", "")), -1, -1)
        attempt = self._attempts.get(key, 0) + 1
        self._attempts[key] = attempt

        if attempt >= MAX_HANDLER_ATTEMPTS:
            self._attempts.pop(key, None)
            self._dead_letter(message, event_id, error, attempt)
            self._commit_offset(f"dead-lettered:{event_id}", message)
            return True

        delay = self._retry_backoff_seconds(attempt)
        logger.warning(
            "Retrying event %s from %s in %.1fs (attempt %d/%d)",
            event_id,
            getattr(message, "topic", "?"),
            delay,
            attempt,
            MAX_HANDLER_ATTEMPTS,
        )
        if self._consumer is not None and position is not None:
            topic, partition, offset = position
            try:
                self._consumer.seek(TopicPartition(topic, partition), offset)
            except Exception as seek_err:  # noqa: BLE001
                logger.warning("Kafka seek failed for %s: %s", event_id, seek_err)
        # The poll loop waits this out (interruptibly) before polling again.
        self._retry_backoff = delay
        return False

    def _dead_letter(
        self, message: Any, event_id: str, error: Exception, attempts: int
    ) -> None:
        topic = str(getattr(message, "topic", "") or "unknown")
        dlq_topic = f"{topic}{DLQ_SUFFIX}"
        position = self._record_position(message)
        dlq_payload = {
            "original_topic": topic,
            "original_partition": position[1] if position else None,
            "original_offset": position[2] if position else None,
            "original_event_id": event_id,
            "attempts": attempts,
            "error": f"{type(error).__name__}: {error}",
            "payload": getattr(message, "value", None),
        }
        if self._kafka_producer is not None:
            try:
                self._kafka_producer.publish(
                    topic=dlq_topic,
                    payload=dlq_payload,
                    key=event_id,
                )
                logger.error(
                    "Event %s from %s dead-lettered to %s after %d attempts: %s",
                    event_id,
                    topic,
                    dlq_topic,
                    attempts,
                    error,
                )
                return
            except Exception as publish_err:  # noqa: BLE001
                logger.error("DLQ publish to %s failed: %s", dlq_topic, publish_err)
        # Last resort: the full record in the log so it can be replayed by hand.
        logger.error(
            "DEAD-LETTER (not published) event %s: %s",
            event_id,
            json.dumps(dlq_payload, default=str, ensure_ascii=False),
        )

    def _process_message(self, message: Any) -> bool:
        """Process a single Kafka message with idempotent handling.

        Extracts the event_id from message headers, checks the idempotent store,
        and delegates to the appropriate handler if not already processed.

        Args:
            message: The Kafka consumer record.

        Returns:
            True when the record is settled (handled, skipped or dead-lettered
            and committed); False when the partition was rewound for a retry.
        """
        # Extract event_id from headers
        event_id = self._extract_event_id(message)
        if event_id is None:
            logger.warning(f"Message on {message.topic} missing event_id header, skipping")
            # Poison / malformed — advance past it so the partition does not stall.
            self._commit_offset("missing-event-id", message)
            return True

        # Idempotent check: skip if already processed
        if self._idempotent_store.contains(event_id):
            logger.debug(f"Skipping duplicate event: {event_id}")
            self._commit_offset(f"duplicate:{event_id}", message)
            return True

        # Extract trace context from Kafka headers for distributed tracing
        headers = message.headers or []
        parent_context = extract_context_from_kafka_headers(headers)

        topic = message.topic
        payload = message.value

        try:
            # Create tracing span if tracing is initialized
            span = None
            try:
                span = start_span(
                    name=f"kafka.consume.{topic}",
                    parent_context=parent_context,
                    attributes={"messaging.topic": topic, "messaging.event_id": event_id},
                )
            except RuntimeError:
                # Tracing not initialized, continue without span
                pass

            if span is not None:
                with span:
                    self._route_message(topic, payload, event_id)
            else:
                self._route_message(topic, payload, event_id)

            # Mark as processed after successful handling
            self._idempotent_store.mark_processed(event_id, topic)
            position = self._record_position(message)
            if position is not None:
                self._attempts.pop(position, None)
            # Commit offset only after success so infra failures can redeliver.
            self._commit_offset(f"processed:{event_id}", message)
            return True

        except Exception as e:
            logger.error(
                f"Error processing event {event_id} from {topic}: {e}",
                exc_info=True,
            )
            # Don't mark as processed; rewind and retry (DLQ after N attempts).
            return self._handle_failure(message, event_id, e)

    def _route_message(self, topic: str, payload: dict[str, Any], event_id: str) -> None:
        """Dispatch a validated message to the topic handler."""
        if topic == "cv.uploaded":
            self._handle_cv_uploaded(payload, event_id)
        elif topic == "job_description.created":
            self._handle_job_description_created(payload, event_id)
        elif topic == "job_description.updated":
            self._handle_job_description_updated(payload, event_id)
        elif topic == "cv.processed":
            self._handle_cv_processed_for_analysis(payload, event_id)
        elif topic == "cv.jd_match.requested":
            self._handle_jd_match_requested(payload, event_id)
        else:
            logger.warning(f"Unknown topic: {topic}")

    def _extract_event_id(self, message: Any) -> Optional[str]:
        """Extract event_id from Kafka message headers.

        The event_id is set by the Outbox Relay Worker as a message header.

        Args:
            message: The Kafka consumer record.

        Returns:
            The event_id string, or None if not found.
        """
        headers = message.headers or []
        for key, value in headers:
            if key == "event_id":
                if isinstance(value, bytes):
                    return value.decode("utf-8")
                return str(value)
        return None

    def _handle_cv_uploaded(self, payload: dict[str, Any], event_id: str) -> None:
        handle_cv_uploaded(
            payload,
            event_id,
            cv_extractor_service=self._cv_extractor_service,
            kafka_producer=self._kafka_producer,
        )

    def _handle_job_description_created(self, payload: dict[str, Any], event_id: str) -> None:
        handle_job_description_created(
            payload,
            event_id,
            jd_analyzer_service=self._jd_analyzer_service,
            kafka_producer=self._kafka_producer,
        )

    def _handle_job_description_updated(self, payload: dict[str, Any], event_id: str) -> None:
        # Reuse the same analysis logic as creation
        handle_job_description_created(
            payload,
            event_id,
            jd_analyzer_service=self._jd_analyzer_service,
            kafka_producer=self._kafka_producer,
        )

    def _handle_cv_processed_for_analysis(self, payload: dict[str, Any], event_id: str) -> None:
        handle_cv_processed_for_analysis(
            payload,
            event_id,
            cv_analysis_service=self._cv_analysis_service,
            kafka_producer=self._kafka_producer,
        )

    def _handle_jd_match_requested(self, payload: dict[str, Any], event_id: str) -> None:
        handle_jd_match_requested(
            payload,
            event_id,
            cv_analysis_service=self._cv_analysis_service,
            kafka_producer=self._kafka_producer,
        )
