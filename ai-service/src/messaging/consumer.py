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
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any, Optional

from kafka import KafkaConsumer as KafkaConsumerClient
from kafka.errors import KafkaError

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

    def start(self) -> None:
        """Start the Kafka consumer in a background thread."""
        if self._running:
            return

        self._idempotent_store.start()
        self._running = True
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
                            self._process_message(message)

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

    def _commit_offset(self, reason: str) -> None:
        """Advance the consumer offset. Safe to call on skip paths.

        Skip paths (missing event_id / already-processed) must still commit,
        otherwise a mark_processed-without-commit race leaves the partition
        stuck redelivering the same record forever.
        """
        if self._consumer is None:
            return
        try:
            self._consumer.commit()
        except Exception as commit_err:
            logger.warning("Kafka commit failed (%s): %s", reason, commit_err)

    def _process_message(self, message: Any) -> None:
        """Process a single Kafka message with idempotent handling.

        Extracts the event_id from message headers, checks the idempotent store,
        and delegates to the appropriate handler if not already processed.

        Args:
            message: The Kafka consumer record.
        """
        # Extract event_id from headers
        event_id = self._extract_event_id(message)
        if event_id is None:
            logger.warning(f"Message on {message.topic} missing event_id header, skipping")
            # Poison / malformed — advance past it so the partition does not stall.
            self._commit_offset("missing-event-id")
            return

        # Idempotent check: skip if already processed
        if self._idempotent_store.contains(event_id):
            logger.debug(f"Skipping duplicate event: {event_id}")
            self._commit_offset(f"duplicate:{event_id}")
            return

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
            self._idempotent_store.mark_processed(event_id)
            # Commit offset only after success so infra failures can redeliver.
            self._commit_offset(f"processed:{event_id}")

        except Exception as e:
            logger.error(
                f"Error processing event {event_id} from {topic}: {e}",
                exc_info=True,
            )
            # Don't mark as processed and don't commit — will be retried on redelivery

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
