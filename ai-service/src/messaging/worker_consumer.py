"""Poll loop shared by the post-interview audit workers (integrity, rich media).

One record at a time; every record is settled through
:class:`messaging.delivery.RecordSettler`, so a failure rewinds the partition
(it is never skipped by a later commit), retries back off exponentially and
exhausted / permanent records go to ``<topic>.dlq`` before their offset is
committed. The worker supplies only ``handle(message)``: return to succeed,
raise :class:`~messaging.errors.PermanentMessageError` for a record that can
never succeed, raise anything else to retry.

Dependency-light (kafka-python + messaging.delivery/producer/serialization)
because the worker images ship a minimal ``src/``.
"""

from __future__ import annotations

import logging
import threading
from typing import Any, Callable, Optional

from kafka import KafkaConsumer as KafkaConsumerClient

from messaging.delivery import (
    RecordSettler,
    RetryPolicy,
    describe_error,
    extract_event_id,
    retry_policy_from_env,
    undecodable_reason,
)
from messaging.producer import AIKafkaProducer
from messaging.serialization import JsonValueDeserializer

logger = logging.getLogger(__name__)

POLL_TIMEOUT_MS = 1000
RECORDS_PER_POLL = 1

RecordHandler = Callable[[Any], None]


def unwrap_session_event(value: Any) -> tuple[str | None, dict[str, Any]]:
    """``(session_id, data)`` from a workflow session event.

    Accepts the envelope ``{payload: {sessionId, ...}}`` or a flat object,
    camelCase or snake_case ids.
    """
    payload = value if isinstance(value, dict) else {}
    inner = payload.get("payload")
    data = inner if isinstance(inner, dict) else payload
    session_id = (
        data.get("sessionId")
        or data.get("session_id")
        or payload.get("sessionId")
        or payload.get("session_id")
    )
    return (str(session_id) if session_id else None), data


class SettledWorkerConsumer:
    """Kafka intake for a worker: poll → handle → commit / retry / dead-letter."""

    def __init__(
        self,
        *,
        name: str,
        topics: list[str],
        group_id: str,
        brokers: str,
        handle: RecordHandler,
        stop_event: threading.Event,
        max_poll_interval_ms: int,
        policy: Optional[RetryPolicy] = None,
        consumer_factory: Optional[Callable[[], Any]] = None,
        producer_factory: Optional[Callable[[], Any]] = None,
    ) -> None:
        self._name = name
        self._topics = list(topics)
        self._group_id = group_id
        self._brokers = brokers
        self._handle = handle
        self._stop = stop_event
        self._max_poll_interval_ms = max_poll_interval_ms
        self._consumer_factory = consumer_factory or self._create_consumer
        self._producer_factory = producer_factory or self._create_dead_letter_producer
        self.consumer: Any = None
        self.dead_letter_producer: Any = None
        self.settler = RecordSettler(
            consumer_getter=lambda: self.consumer,
            dead_letter_producer_getter=lambda: self.dead_letter_producer,
            policy=policy or retry_policy_from_env(),
        )

    def _create_consumer(self) -> KafkaConsumerClient:
        return KafkaConsumerClient(
            *self._topics,
            bootstrap_servers=[b.strip() for b in self._brokers.split(",")],
            group_id=self._group_id,
            enable_auto_commit=False,
            auto_offset_reset="earliest",
            value_deserializer=JsonValueDeserializer(),
            max_poll_records=RECORDS_PER_POLL,
            max_poll_interval_ms=self._max_poll_interval_ms,
        )

    def _create_dead_letter_producer(self) -> AIKafkaProducer:
        producer = AIKafkaProducer(brokers=self._brokers, client_id=f"{self._name}-dlq")
        producer.start()
        return producer

    def run(self) -> None:
        """Consume until stopped. Kafka/connection errors propagate to the
        caller's reconnect loop; the consumer and producer are always closed."""
        try:
            self.consumer = self._consumer_factory()
            self.dead_letter_producer = self._producer_factory()
            while not self._stop.is_set():
                self.poll_once()
        finally:
            self._close()

    def poll_once(self) -> None:
        polled = self.consumer.poll(timeout_ms=POLL_TIMEOUT_MS, max_records=RECORDS_PER_POLL)
        for _tp, messages in (polled or {}).items():
            for message in messages:
                if self._stop.is_set():
                    return
                if not self.process(message):
                    # Rewound: wait (interruptibly), then re-poll the same record.
                    self._stop.wait(self.settler.retry_backoff)
                    return

    def process(self, message: Any) -> bool:
        """Settle one record. True = committed, False = rewound for retry."""
        event_id = extract_event_id(message)
        pending = self.settler.retry_pending_dead_letter(message, event_id)
        if pending is not None:
            return pending

        decode_failure = undecodable_reason(message)
        if decode_failure is not None:
            return self.settler.dead_letter(message, decode_failure, 1, event_id)

        try:
            self._handle(message)
        except Exception as exc:  # noqa: BLE001
            # Reference fields only — never the payload.
            logger.error(
                "%s failed for %s[%s]@%s event=%s: %s",
                self._name,
                getattr(message, "topic", "?"),
                getattr(message, "partition", "?"),
                getattr(message, "offset", "?"),
                event_id,
                describe_error(exc),
                exc_info=True,
            )
            return self.settler.failed(message, exc, event_id)
        return self.settler.succeeded(message, event_id)

    def _close(self) -> None:
        consumer, self.consumer = self.consumer, None
        producer, self.dead_letter_producer = self.dead_letter_producer, None
        for resource in (consumer, producer):
            if resource is None:
                continue
            try:
                resource.close()
            except Exception:  # noqa: BLE001
                pass
