"""Kafka producer for the AI Service.

Publishes processed events (cv.processed, job_description.analyzed)
back to Kafka after the AI Service completes its processing.
"""

from __future__ import annotations

import logging
import time
import uuid
from typing import Any, Optional

from kafka import KafkaProducer as KafkaProducerClient
from kafka.errors import KafkaError

from messaging.serialization import JsonValueSerializer, Utf8KeySerializer

logger = logging.getLogger(__name__)

# Broker acknowledgement wait for one publish (acks=all).
PUBLISH_TIMEOUT_SECONDS = 10


class AIKafkaProducer:
    """Kafka producer for publishing AI Service output events.

    Publishes events such as:
    - cv.processed: after CV text extraction completes
    - job_description.analyzed: after JD analysis completes
    """

    def __init__(
        self,
        brokers: str = "kafka:9092",
        client_id: str = "ai-service-producer",
    ) -> None:
        """Initialize the Kafka producer.

        Args:
            brokers: Comma-separated list of Kafka broker addresses.
            client_id: Client identifier for Kafka.
        """
        self._brokers = brokers
        self._client_id = client_id
        self._producer: Optional[KafkaProducerClient] = None

    def start(self) -> None:
        """Initialize and start the Kafka producer connection."""
        broker_list = [b.strip() for b in self._brokers.split(",")]
        self._producer = KafkaProducerClient(
            bootstrap_servers=broker_list,
            client_id=self._client_id,
            value_serializer=JsonValueSerializer(),
            key_serializer=Utf8KeySerializer(),
            acks="all",
            retries=3,
            retry_backoff_ms=100,
        )
        logger.info(f"Kafka producer started (brokers={self._brokers})")

    def publish(
        self,
        topic: str,
        payload: dict[str, Any],
        key: Optional[str] = None,
        event_id: Optional[str] = None,
    ) -> None:
        """Publish an event to a Kafka topic.

        Args:
            topic: The Kafka topic to publish to.
            payload: The event payload (will be JSON-serialized).
            key: Optional partition key.
            event_id: Optional event ID for tracing. Generated if not provided.
        """
        if self._producer is None:
            raise RuntimeError("Kafka producer not started. Call start() first.")

        if event_id is None:
            event_id = str(uuid.uuid4())

        # Add metadata to payload
        message = {
            **payload,
            "event_id": event_id,
            "source": "ai-service",
            "timestamp": time.time(),
        }

        headers = [
            ("event_id", event_id.encode("utf-8")),
            ("source", b"ai-service"),
        ]

        try:
            future = self._producer.send(
                topic=topic,
                value=message,
                key=key,
                headers=headers,
            )
            # Wait for the send to complete (with timeout)
            future.get(timeout=PUBLISH_TIMEOUT_SECONDS)
            logger.info(f"Published event to {topic}: event_id={event_id}")
        except KafkaError as e:
            logger.error(f"Failed to publish event to {topic}: {e}")
            raise

    def publish_raw(
        self,
        topic: str,
        value: bytes | None,
        key: bytes | None = None,
        headers: list[tuple[str, bytes]] | None = None,
    ) -> None:
        """Republish bytes unchanged (dead-letter path; no metadata added).

        Raises on failure so the caller can keep the source offset uncommitted.
        """
        if self._producer is None:
            raise RuntimeError("Kafka producer not started. Call start() first.")
        future = self._producer.send(
            topic=topic,
            value=value,
            key=key,
            headers=list(headers or []),
        )
        future.get(timeout=PUBLISH_TIMEOUT_SECONDS)

    def flush(self) -> None:
        """Flush any buffered messages."""
        if self._producer:
            self._producer.flush()

    def close(self) -> None:
        """Close the Kafka producer connection."""
        if self._producer:
            self._producer.flush()
            self._producer.close()
            self._producer = None
            logger.info("Kafka producer closed")

    def shutdown(self) -> None:
        """Alias for close() to match ServiceRegistry shutdown convention."""
        self.close()
