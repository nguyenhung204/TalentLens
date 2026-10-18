"""At-least-once settlement of Kafka records: commit, retry, dead-letter.

One implementation shared by :class:`messaging.consumer.AIKafkaConsumer` and
the integrity / rich-media workers, so every ai-service consumer follows the
same contract:

- success → commit exactly past the record (never the whole polled batch);
- :class:`~messaging.errors.PermanentMessageError` or an undecodable value →
  dead-letter to ``<topic>.dlq`` now, then commit;
- any other failure → seek the partition back to the failed offset and retry
  with exponential backoff; after ``max_attempts`` dead-letter, then commit;
- dead-letter publish failure → do NOT commit. The record is rewound and only
  the dead-letter publish is retried (the handler does not run again). Losing
  a record (commit without a DLQ copy) or writing its payload — PII such as CV
  data — into logs are both worse than a partition paused while Kafka itself
  is unhealthy.

The dead-letter record is the original value and key, unchanged, with the
original headers plus ``x-dlq-reason``, ``x-dlq-source-topic`` and
``x-dlq-attempts``, ``x-dlq-source-service: ai-service`` (and the source
partition/offset). Logs carry only
topic/partition/offset/eventId and the reason — never the payload.

Dependency-light on purpose (kafka-python + stdlib): the slim worker images
import it.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from typing import Any, Callable, Optional, Protocol

from kafka.structs import OffsetAndMetadata, TopicPartition

from messaging.errors import PermanentMessageError
from messaging.serialization import UndecodableValue

logger = logging.getLogger(__name__)

DLQ_SUFFIX = ".dlq"
EVENT_ID_HEADER = "event_id"
HEADER_DLQ_REASON = "x-dlq-reason"
HEADER_DLQ_SOURCE_TOPIC = "x-dlq-source-topic"
HEADER_DLQ_ATTEMPTS = "x-dlq-attempts"
HEADER_DLQ_SOURCE_PARTITION = "x-dlq-source-partition"
HEADER_DLQ_SOURCE_OFFSET = "x-dlq-source-offset"
# Which service parked the record (read by the gateway admin DLQ page).
HEADER_DLQ_SOURCE_SERVICE = "x-dlq-source-service"
DLQ_SOURCE_SERVICE = "ai-service"
_DLQ_HEADER_KEYS = frozenset(
    {
        HEADER_DLQ_REASON,
        HEADER_DLQ_SOURCE_TOPIC,
        HEADER_DLQ_ATTEMPTS,
        HEADER_DLQ_SOURCE_PARTITION,
        HEADER_DLQ_SOURCE_OFFSET,
        HEADER_DLQ_SOURCE_SERVICE,
    }
)
# Exception text can be long (tracebacks in messages); headers stay small.
MAX_DLQ_REASON_CHARS = 500

RecordPosition = tuple[str, int, int]


@dataclass(frozen=True)
class PendingDeadLetter:
    """A dead-letter write that failed and is retried on redelivery.

    ``cause`` is the handler error that led to the dead-letter (None for
    decode / missing-header poison), so the caller can still run its
    "retries exhausted" side effects once the write finally succeeds.
    """

    reason: str
    attempts: int
    cause: BaseException | None = None


class DeadLetterProducer(Protocol):
    """Anything that can republish raw bytes (``AIKafkaProducer.publish_raw``)."""

    def publish_raw(
        self,
        topic: str,
        value: bytes | None,
        key: bytes | None = None,
        headers: list[tuple[str, bytes]] | None = None,
    ) -> None: ...


@dataclass(frozen=True)
class RetryPolicy:
    """How often and how patiently a failing record is retried."""

    max_attempts: int
    backoff_base_seconds: float
    backoff_max_seconds: float

    def backoff_seconds(self, attempt: int) -> float:
        return min(
            self.backoff_max_seconds,
            self.backoff_base_seconds * (2 ** max(0, attempt - 1)),
        )


def retry_policy_from_env() -> RetryPolicy:
    """KAFKA_MAX_HANDLER_ATTEMPTS / KAFKA_RETRY_BACKOFF_SECONDS / _MAX_SECONDS."""
    return RetryPolicy(
        max_attempts=max(1, int(os.environ.get("KAFKA_MAX_HANDLER_ATTEMPTS", "5"))),
        backoff_base_seconds=float(os.environ.get("KAFKA_RETRY_BACKOFF_SECONDS", "2")),
        backoff_max_seconds=float(os.environ.get("KAFKA_RETRY_BACKOFF_MAX_SECONDS", "60")),
    )


def dead_letter_topic(topic: str) -> str:
    return f"{topic}{DLQ_SUFFIX}"


def record_position(message: Any) -> RecordPosition | None:
    topic = getattr(message, "topic", None)
    partition = getattr(message, "partition", None)
    offset = getattr(message, "offset", None)
    if not isinstance(topic, str) or not isinstance(partition, int) or not isinstance(offset, int):
        return None
    return topic, partition, offset


def extract_event_id(message: Any) -> Optional[str]:
    """The ``event_id`` header set by the outbox relay, or None."""
    for key, value in getattr(message, "headers", None) or []:
        if key == EVENT_ID_HEADER:
            if isinstance(value, (bytes, bytearray)):
                return bytes(value).decode("utf-8", errors="replace")
            return str(value)
    return None


def offset_and_metadata(offset: int) -> OffsetAndMetadata:
    # kafka-python >= 2.1 added leader_epoch; 2.0.x takes (offset, metadata).
    if len(getattr(OffsetAndMetadata, "_fields", ())) >= 3:
        return OffsetAndMetadata(offset, None, -1)
    return OffsetAndMetadata(offset, None)  # type: ignore[call-arg]


def describe_error(error: BaseException) -> str:
    return f"{type(error).__name__}: {error}"[:MAX_DLQ_REASON_CHARS]


def _dead_letter_value(message: Any) -> bytes | None:
    value = getattr(message, "value", None)
    if value is None:
        return None
    if isinstance(value, UndecodableValue):
        return value.raw
    if isinstance(value, (bytes, bytearray)):
        return bytes(value)
    return json.dumps(value, ensure_ascii=False, default=str).encode("utf-8")


def _dead_letter_key(message: Any) -> bytes | None:
    key = getattr(message, "key", None)
    if key is None:
        return None
    if isinstance(key, (bytes, bytearray)):
        return bytes(key)
    return str(key).encode("utf-8")


def _dead_letter_headers(
    message: Any, reason: str, attempts: int, position: RecordPosition | None
) -> list[tuple[str, bytes]]:
    original = [
        (str(k), v if isinstance(v, bytes) else str(v).encode("utf-8"))
        for k, v in (getattr(message, "headers", None) or [])
        if k not in _DLQ_HEADER_KEYS
    ]
    topic = str(getattr(message, "topic", "") or "unknown")
    extra = [
        (HEADER_DLQ_REASON, reason[:MAX_DLQ_REASON_CHARS].encode("utf-8")),
        (HEADER_DLQ_SOURCE_TOPIC, topic.encode("utf-8")),
        (HEADER_DLQ_ATTEMPTS, str(attempts).encode("utf-8")),
        (HEADER_DLQ_SOURCE_SERVICE, DLQ_SOURCE_SERVICE.encode("utf-8")),
    ]
    if position is not None:
        extra.append((HEADER_DLQ_SOURCE_PARTITION, str(position[1]).encode("utf-8")))
        extra.append((HEADER_DLQ_SOURCE_OFFSET, str(position[2]).encode("utf-8")))
    return original + extra


def undecodable_reason(message: Any) -> str | None:
    """Decode-failure reason when the record value is not valid JSON."""
    value = getattr(message, "value", None)
    if isinstance(value, UndecodableValue):
        return f"undecodable value: {value.reason}"
    return None


class RecordSettler:
    """Per-consumer bookkeeping of attempts, rewinds, commits and DLQ writes.

    ``consumer_getter`` returns the live kafka-python consumer (or None while
    disconnected), so the settler survives reconnects without rebinding.
    Returned booleans follow one convention: True = the record is settled
    (committed), False = the partition was rewound and the caller must wait
    ``retry_backoff`` seconds and re-poll.
    """

    def __init__(
        self,
        *,
        consumer_getter: Callable[[], Any],
        dead_letter_producer_getter: Callable[[], DeadLetterProducer | None],
        policy: RetryPolicy,
    ) -> None:
        self._consumer_getter = consumer_getter
        self._dead_letter_producer_getter = dead_letter_producer_getter
        self.policy = policy
        # Only the record at the head of a rewound partition can be in these
        # maps, so they stay tiny.
        self._attempts: dict[RecordPosition, int] = {}
        self._pending_dead_letters: dict[RecordPosition, PendingDeadLetter] = {}
        self.retry_backoff = 0.0

    # ── commit / rewind ────────────────────────────────────────────────────
    def commit(self, message: Any, reason: str) -> bool:
        """Commit exactly past ``message``; never raises."""
        consumer = self._consumer_getter()
        if consumer is None:
            return False
        position = record_position(message)
        try:
            if position is None:
                consumer.commit()
            else:
                topic, partition, offset = position
                consumer.commit({TopicPartition(topic, partition): offset_and_metadata(offset + 1)})
            return True
        except Exception as commit_err:  # noqa: BLE001
            logger.warning("Kafka commit failed (%s): %s", reason, commit_err)
            return False

    def _rewind(self, message: Any, delay: float, event_id: str | None) -> bool:
        consumer = self._consumer_getter()
        position = record_position(message)
        if consumer is not None and position is not None:
            topic, partition, offset = position
            try:
                consumer.seek(TopicPartition(topic, partition), offset)
            except Exception as seek_err:  # noqa: BLE001
                logger.warning("Kafka seek failed for event %s: %s", event_id, seek_err)
        self.retry_backoff = delay
        return False

    def defer(self, message: Any, delay: float, event_id: str | None = None) -> bool:
        """Re-poll this record later without counting a failed attempt."""
        return self._rewind(message, delay, event_id)

    # ── outcomes ───────────────────────────────────────────────────────────
    def succeeded(self, message: Any, event_id: str | None = None) -> bool:
        position = record_position(message)
        if position is not None:
            self._attempts.pop(position, None)
        self.commit(message, f"processed:{event_id}")
        return True

    def failed(self, message: Any, error: BaseException, event_id: str | None = None) -> bool:
        """Retry with backoff, or dead-letter (permanent error / attempts spent)."""
        position = record_position(message)
        key = position or (str(getattr(message, "topic", "")), -1, -1)
        if isinstance(error, PermanentMessageError):
            self._attempts.pop(key, None)
            return self.dead_letter(message, describe_error(error), 1, event_id, cause=error)

        attempt = self._attempts.get(key, 0) + 1
        self._attempts[key] = attempt
        if attempt >= self.policy.max_attempts:
            self._attempts.pop(key, None)
            return self.dead_letter(message, describe_error(error), attempt, event_id, cause=error)

        delay = self.policy.backoff_seconds(attempt)
        logger.warning(
            "Retrying event %s from %s in %.1fs (attempt %d/%d): %s",
            event_id,
            getattr(message, "topic", "?"),
            delay,
            attempt,
            self.policy.max_attempts,
            describe_error(error),
        )
        return self._rewind(message, delay, event_id)

    def dead_letter(
        self,
        message: Any,
        reason: str,
        attempts: int,
        event_id: str | None = None,
        *,
        cause: BaseException | None = None,
    ) -> bool:
        """Publish to ``<topic>.dlq`` and commit; on publish failure rewind.

        ``cause`` is remembered with a failed write (see :class:`PendingDeadLetter`).
        """
        position = record_position(message)
        topic = str(getattr(message, "topic", "") or "unknown")
        dlq_topic = dead_letter_topic(topic)
        where = f"{topic}[{position[1]}]@{position[2]}" if position else topic
        producer = self._dead_letter_producer_getter()
        try:
            if producer is None:
                raise RuntimeError("no dead-letter producer configured")
            producer.publish_raw(
                topic=dlq_topic,
                value=_dead_letter_value(message),
                key=_dead_letter_key(message),
                headers=_dead_letter_headers(message, reason, attempts, position),
            )
        except Exception as publish_err:  # noqa: BLE001
            if position is not None:
                self._pending_dead_letters[position] = PendingDeadLetter(reason, attempts, cause)
            logger.error(
                "DLQ publish to %s failed for %s event=%s (%s); offset NOT committed, "
                "will retry the dead-letter write",
                dlq_topic,
                where,
                event_id,
                describe_error(publish_err),
            )
            return self._rewind(message, self.policy.backoff_max_seconds, event_id)

        if position is not None:
            self._pending_dead_letters.pop(position, None)
        logger.error(
            "Dead-lettered %s event=%s to %s after %d attempt(s): %s",
            where,
            event_id,
            dlq_topic,
            attempts,
            reason,
        )
        self.commit(message, f"dead-lettered:{event_id}")
        return True

    def pending_dead_letter(self, message: Any) -> PendingDeadLetter | None:
        """The failed dead-letter write waiting for this record, if any."""
        position = record_position(message)
        if position is None:
            return None
        return self._pending_dead_letters.get(position)

    def retry_pending_dead_letter(self, message: Any, event_id: str | None = None) -> bool | None:
        """Finish an earlier failed DLQ write for this record.

        Returns None when nothing is pending (process the record normally),
        else the settlement result of the dead-letter retry.
        """
        pending = self.pending_dead_letter(message)
        if pending is None:
            return None
        return self.dead_letter(
            message, pending.reason, pending.attempts, event_id, cause=pending.cause
        )
