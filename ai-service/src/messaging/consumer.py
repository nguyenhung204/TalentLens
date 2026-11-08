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

Delivery guarantees (settlement lives in :mod:`messaging.delivery`):
    - max_poll_records=1 and an explicit per-message offset commit, so a commit
      after one success can never also commit later (unprocessed) records.
    - Undecodable JSON, a missing event_id header or a handler
      ``PermanentMessageError`` → ``<topic>.dlq`` immediately, then commit.
    - Any other handler failure seeks the partition back to the failed offset
      and retries with exponential backoff; after KAFKA_MAX_HANDLER_ATTEMPTS
      the record goes to ``<topic>.dlq`` and only then is its offset committed.
    - An event is claimed atomically in the idempotent store before its
      handler runs; the claim is released on a retryable failure.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any, Optional

from kafka import KafkaConsumer as KafkaConsumerClient
from kafka.errors import KafkaError

from infrastructure.idempotent_store import ClaimResult, IdempotentStore
from messaging.errors import PermanentMessageError
from messaging.delivery import (
    DLQ_SUFFIX,  # noqa: F401 - re-exported for callers/tests
    RecordSettler,
    RetryPolicy,
    describe_error,
    extract_event_id,
    retry_policy_from_env,
    undecodable_reason,
)
from messaging.handlers import (
    handle_cv_processed_for_analysis,
    handle_cv_uploaded,
    handle_jd_match_requested,
    handle_job_description_created,
    publish_retries_exhausted,
)
from cv_analysis.llm_client import llm_usage_scope
from infrastructure.observability import extract_context_from_kafka_headers, start_span
from messaging.serialization import JsonValueDeserializer

logger = logging.getLogger(__name__)

# Topics to subscribe to
TOPICS = ["cv.uploaded", "job_description.created", "job_description.updated", "cv.processed", "cv.jd_match.requested"]

# Consumer group ID
CONSUMER_GROUP_ID = "ai-service-consumer"

_ENV_RETRY_POLICY = retry_policy_from_env()
MAX_HANDLER_ATTEMPTS = _ENV_RETRY_POLICY.max_attempts
RETRY_BACKOFF_BASE_SECONDS = _ENV_RETRY_POLICY.backoff_base_seconds
RETRY_BACKOFF_MAX_SECONDS = _ENV_RETRY_POLICY.backoff_max_seconds
# CV analysis / JD match handlers make several LLM calls (minutes under provider
# rate limits). Must exceed worst-case handler time + retry backoff or the
# broker evicts the consumer mid-job and the record is redelivered elsewhere.
MAX_POLL_INTERVAL_MS = int(os.environ.get("KAFKA_MAX_POLL_INTERVAL_MS", str(15 * 60 * 1000)))
MAX_POLL_RECORDS = max(1, int(os.environ.get("KAFKA_MAX_POLL_RECORDS", "1")))
# Another consumer holds a live claim on the event (rebalance overlap or a
# crashed worker whose lease has not expired): re-check after this delay.
CLAIM_BUSY_RETRY_SECONDS = 30.0
MISSING_EVENT_ID_REASON = "missing event_id header"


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
            kafka_producer: Producer for publishing result events (and DLQ).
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
        self._settler = RecordSettler(
            consumer_getter=lambda: self._consumer,
            dead_letter_producer_getter=lambda: self._kafka_producer,
            # Read at construction so tests (and env overrides) can tune it.
            policy=RetryPolicy(
                max_attempts=MAX_HANDLER_ATTEMPTS,
                backoff_base_seconds=RETRY_BACKOFF_BASE_SECONDS,
                backoff_max_seconds=RETRY_BACKOFF_MAX_SECONDS,
            ),
        )

    @property
    def _retry_backoff(self) -> float:
        return self._settler.retry_backoff

    @_retry_backoff.setter
    def _retry_backoff(self, value: float) -> None:
        self._settler.retry_backoff = value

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

    def _process_message(self, message: Any) -> bool:
        """Process a single Kafka message with idempotent handling.

        Returns:
            True when the record is settled (handled, skipped or dead-lettered
            and committed); False when the partition was rewound for a retry.
        """
        event_id = self._extract_event_id(message)
        topic = message.topic

        pending_dead_letter = self._settler.pending_dead_letter(message)
        if pending_dead_letter is not None:
            settled = bool(self._settler.retry_pending_dead_letter(message, event_id))
            if settled:
                self._after_dead_lettered(topic, message, event_id, pending_dead_letter.cause)
            return settled

        decode_failure = undecodable_reason(message)
        if decode_failure is not None:
            return self._settler.dead_letter(message, decode_failure, 1, event_id)
        if event_id is None:
            logger.warning("Message on %s missing event_id header; dead-lettering", topic)
            return self._settler.dead_letter(message, MISSING_EVENT_ID_REASON, 1, None)

        claim = self._idempotent_store.claim(event_id, topic)
        if claim is ClaimResult.ALREADY_PROCESSED:
            logger.debug(f"Skipping duplicate event: {event_id}")
            # Commit even here so a prior commit failure cannot stall the partition.
            self._settler.commit(message, f"duplicate:{event_id}")
            return True
        if claim is ClaimResult.IN_FLIGHT:
            logger.info("Event %s is claimed by another consumer; re-checking later", event_id)
            return self._settler.defer(message, CLAIM_BUSY_RETRY_SECONDS, event_id)

        try:
            self._dispatch_with_trace(message, event_id)
        except Exception as e:
            # Reference fields only — the payload (CV data) never goes to logs.
            logger.error(
                "Error processing event %s from %s[%s]@%s: %s",
                event_id,
                topic,
                getattr(message, "partition", "?"),
                getattr(message, "offset", "?"),
                describe_error(e),
                exc_info=True,
            )
            settled = self._settler.failed(message, e, event_id)
            if settled:
                self._after_dead_lettered(topic, message, event_id, e)
            else:
                self._idempotent_store.release(event_id)
            return settled

        self._idempotent_store.mark_processed(event_id, topic)
        return self._settler.succeeded(message, event_id)

    def _after_dead_lettered(
        self, topic: str, message: Any, event_id: Optional[str], cause: Optional[BaseException]
    ) -> None:
        """Side effects of a handler failure that ended in the DLQ.

        Runs once, whether the dead-letter write succeeded first time or only
        on a later redelivery (``retry_pending_dead_letter``).
        """
        if event_id is not None:
            # Dead-lettered: a redelivery must not run the handler again.
            self._idempotent_store.mark_processed(event_id, topic)
        if cause is not None and not isinstance(cause, PermanentMessageError):
            self._notify_retries_exhausted(topic, message.value, cause)

    def _notify_retries_exhausted(self, topic: str, payload: Any, error: Exception) -> None:
        try:
            publish_retries_exhausted(
                topic,
                payload,
                error,
                cv_analysis_service=self._cv_analysis_service,
                kafka_producer=self._kafka_producer,
            )
        except Exception as notify_err:  # noqa: BLE001
            logger.error("Publishing final failure event for %s failed: %s", topic, notify_err)

    def _dispatch_with_trace(self, message: Any, event_id: str) -> None:
        topic = message.topic
        parent_context = extract_context_from_kafka_headers(message.headers or [])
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

        with llm_usage_scope(f"kafka:{topic}"):
            if span is not None:
                with span:
                    self._route_message(topic, message.value, event_id)
            else:
                self._route_message(topic, message.value, event_id)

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
        """Extract the event_id header set by the Outbox Relay Worker."""
        return extract_event_id(message)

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
