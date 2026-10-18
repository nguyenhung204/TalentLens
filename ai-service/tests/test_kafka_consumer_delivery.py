"""Delivery guarantees of AIKafkaConsumer: no skipped failures, retry, DLQ."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any
from unittest.mock import MagicMock, patch

from kafka.structs import TopicPartition

import messaging.consumer as consumer_module
from infrastructure.idempotent_store import ClaimResult, IdempotentStore
from messaging.consumer import AIKafkaConsumer
from messaging.errors import PermanentMessageError
from messaging.serialization import JsonValueDeserializer, UndecodableValue


@dataclass
class Record:
    topic: str
    value: Any
    headers: list = field(default_factory=list)
    offset: int = 0
    partition: int = 0
    key: bytes | None = None


def _record(event_id: str, offset: int, topic: str = "cv.uploaded") -> Record:
    return Record(
        topic=topic,
        value={"userId": "u", "fileId": "f", "minioPath": "p"},
        headers=[("event_id", event_id.encode())],
        offset=offset,
        partition=3,
        key=b"u",
    )


def _consumer(producer: MagicMock | None = None, store: IdempotentStore | None = None) -> AIKafkaConsumer:
    consumer = AIKafkaConsumer(
        brokers="localhost:9092",
        idempotent_store=store or IdempotentStore(),
        cv_extractor_service=MagicMock(),
        kafka_producer=producer or MagicMock(),
    )
    consumer._consumer = MagicMock()
    return consumer


def _committed_offsets(kafka: MagicMock) -> list[int]:
    out = []
    for call in kafka.commit.call_args_list:
        offsets = call.args[0] if call.args else call.kwargs.get("offsets")
        for meta in offsets.values():
            out.append(meta.offset)
    return out


def _dlq_call(producer: MagicMock) -> dict:
    producer.publish_raw.assert_called_once()
    return producer.publish_raw.call_args.kwargs


def test_success_commits_exactly_past_this_record():
    consumer = _consumer()
    consumer._process_message(_record("evt-1", offset=41))

    consumer._consumer.commit.assert_called_once()
    offsets = consumer._consumer.commit.call_args.args[0]
    assert list(offsets) == [TopicPartition("cv.uploaded", 3)]
    assert _committed_offsets(consumer._consumer) == [42]


def test_failed_record_is_rewound_not_skipped():
    """A failure must not let a later success in the batch commit past it."""
    consumer = _consumer()
    kafka = consumer._consumer
    with patch.object(consumer, "_handle_cv_uploaded", side_effect=RuntimeError("db down")):
        settled = consumer._process_message(_record("evt-fail", offset=10))

    assert settled is False
    kafka.commit.assert_not_called()
    kafka.seek.assert_called_once_with(TopicPartition("cv.uploaded", 3), 10)
    assert consumer._retry_backoff > 0
    assert consumer._idempotent_store.contains("evt-fail") is False


def test_retryable_failure_releases_claim_so_retry_reprocesses():
    consumer = _consumer()
    record = _record("evt-retry", offset=5)
    handler = MagicMock(side_effect=[RuntimeError("minio down"), None])
    with patch.object(consumer, "_handle_cv_uploaded", handler):
        assert consumer._process_message(record) is False
        assert consumer._process_message(record) is True

    assert handler.call_count == 2
    assert _committed_offsets(consumer._consumer) == [6]
    assert consumer._idempotent_store.contains("evt-retry") is True


def test_poll_loop_stops_partition_batch_after_failure(monkeypatch):
    """Records after a failed one in the same poll are not processed (they are
    re-fetched after the seek), so their commit can never skip the failure."""
    consumer = _consumer()
    batch = {
        TopicPartition("cv.uploaded", 3): [
            _record("evt-a", offset=10),
            _record("evt-b", offset=11),
        ]
    }
    processed: list[str] = []

    def fake_process(message):
        processed.append(message.headers[0][1].decode())
        consumer._running = False  # one poll iteration only
        return False

    fake_kafka = MagicMock()
    fake_kafka.poll.return_value = batch
    monkeypatch.setattr(consumer, "_create_consumer", lambda: fake_kafka)
    monkeypatch.setattr(consumer, "_process_message", fake_process)
    consumer._running = True
    consumer._retry_backoff = 0.0
    consumer._consume_loop()

    assert processed == ["evt-a"]


def test_dead_letters_after_max_attempts_then_commits(monkeypatch):
    monkeypatch.setattr(consumer_module, "MAX_HANDLER_ATTEMPTS", 3)
    producer = MagicMock()
    consumer = _consumer(producer)
    kafka = consumer._consumer
    record = _record("evt-poison", offset=7)

    with patch.object(consumer, "_handle_cv_uploaded", side_effect=ValueError("bad payload")):
        results = [consumer._process_message(record) for _ in range(3)]

    assert results == [False, False, True]
    assert kafka.seek.call_count == 2
    dlq = _dlq_call(producer)
    assert dlq["topic"] == "cv.uploaded.dlq"
    # Original message unchanged, failure recorded in headers.
    assert json.loads(dlq["value"]) == record.value
    assert dlq["key"] == b"u"
    headers = dict(dlq["headers"])
    assert headers["event_id"] == b"evt-poison"
    assert headers["x-dlq-source-topic"] == b"cv.uploaded"
    assert headers["x-dlq-attempts"] == b"3"
    assert b"bad payload" in headers["x-dlq-reason"]
    assert headers["x-dlq-source-offset"] == b"7"
    assert headers["x-dlq-source-service"] == b"ai-service"
    assert _committed_offsets(kafka) == [8]
    # Dead-lettered events are settled: a redelivery is skipped.
    assert consumer._idempotent_store.contains("evt-poison") is True


def test_permanent_handler_error_dead_letters_on_first_attempt():
    producer = MagicMock()
    consumer = _consumer(producer)
    with patch.object(
        consumer, "_handle_cv_uploaded", side_effect=PermanentMessageError("missing fileId")
    ):
        assert consumer._process_message(_record("evt-perm", offset=3)) is True

    consumer._consumer.seek.assert_not_called()
    assert dict(_dlq_call(producer)["headers"])["x-dlq-attempts"] == b"1"
    assert _committed_offsets(consumer._consumer) == [4]


def test_dlq_publish_failure_keeps_offset_and_never_logs_payload(monkeypatch, caplog):
    monkeypatch.setattr(consumer_module, "MAX_HANDLER_ATTEMPTS", 1)
    producer = MagicMock()
    producer.publish_raw.side_effect = [RuntimeError("broker down"), None]
    consumer = _consumer(producer)
    record = _record("evt-x", offset=1)
    handler = MagicMock(side_effect=ValueError("bad"))

    with patch.object(consumer, "_handle_cv_uploaded", handler):
        with caplog.at_level("INFO"):
            assert consumer._process_message(record) is False
        # Not committed: the record would otherwise be lost (no DLQ copy).
        consumer._consumer.commit.assert_not_called()
        consumer._consumer.seek.assert_called_with(TopicPartition("cv.uploaded", 3), 1)
        assert "minioPath" not in caplog.text
        assert '"p"' not in caplog.text

        # Redelivery retries only the dead-letter write, not the handler.
        assert consumer._process_message(record) is True

    assert handler.call_count == 1
    assert producer.publish_raw.call_count == 2
    assert _committed_offsets(consumer._consumer) == [2]


def test_retries_exhausted_notice_survives_a_failed_dlq_write(monkeypatch):
    """DLQ write fails, succeeds on redelivery → cv.*.failed published once."""
    monkeypatch.setattr(consumer_module, "MAX_HANDLER_ATTEMPTS", 1)
    producer = MagicMock()
    producer.publish_raw.side_effect = [RuntimeError("broker down"), None, None]
    consumer = _consumer(producer)
    record = _record("evt-exhausted", offset=12)

    with patch.object(consumer, "_handle_cv_uploaded", side_effect=RuntimeError("db down")):
        with patch.object(consumer_module, "publish_retries_exhausted") as notify:
            assert consumer._process_message(record) is False
            notify.assert_not_called()  # not settled yet
            assert consumer._process_message(record) is True
            # A later redelivery is a duplicate: no second notice.
            assert consumer._process_message(record) is True

    notify.assert_called_once()
    assert notify.call_args.args[0] == "cv.uploaded"
    assert str(notify.call_args.args[2]) == "db down"
    assert consumer._idempotent_store.contains("evt-exhausted") is True


def test_permanent_error_with_failed_dlq_write_never_notifies():
    producer = MagicMock()
    producer.publish_raw.side_effect = [RuntimeError("broker down"), None]
    consumer = _consumer(producer)
    record = _record("evt-perm-retry", offset=13)

    with patch.object(
        consumer, "_handle_cv_uploaded", side_effect=PermanentMessageError("missing fileId")
    ):
        with patch.object(consumer_module, "publish_retries_exhausted") as notify:
            assert consumer._process_message(record) is False
            assert consumer._process_message(record) is True

    notify.assert_not_called()


def test_undecodable_json_is_dead_lettered_not_raised_in_poll():
    raw = b"{not json"
    value = JsonValueDeserializer().deserialize("cv.uploaded", [], raw)
    assert isinstance(value, UndecodableValue)  # never raises inside poll()

    producer = MagicMock()
    consumer = _consumer(producer)
    record = Record(
        topic="cv.uploaded",
        value=value,
        headers=[("event_id", b"evt-bad-json")],
        offset=9,
        partition=0,
    )
    with patch.object(consumer, "_handle_cv_uploaded") as handler:
        assert consumer._process_message(record) is True

    handler.assert_not_called()
    dlq = _dlq_call(producer)
    assert dlq["value"] == raw  # raw bytes, unchanged
    assert b"undecodable" in dict(dlq["headers"])["x-dlq-reason"]
    assert _committed_offsets(consumer._consumer) == [10]


def test_missing_event_id_is_dead_lettered_and_committed():
    producer = MagicMock()
    consumer = _consumer(producer)
    record = _record("unused", offset=4)
    record.headers = []
    with patch.object(consumer, "_handle_cv_uploaded") as handler:
        assert consumer._process_message(record) is True

    handler.assert_not_called()
    assert _dlq_call(producer)["topic"] == "cv.uploaded.dlq"
    assert _committed_offsets(consumer._consumer) == [5]


def test_event_claimed_elsewhere_is_deferred_without_running_handler():
    store = MagicMock(spec=IdempotentStore)
    store.claim.return_value = ClaimResult.IN_FLIGHT
    consumer = _consumer(store=store)
    with patch.object(consumer, "_handle_cv_uploaded") as handler:
        assert consumer._process_message(_record("evt-busy", offset=2)) is False

    handler.assert_not_called()
    consumer._consumer.commit.assert_not_called()
    consumer._consumer.seek.assert_called_once_with(TopicPartition("cv.uploaded", 3), 2)
    assert consumer._retry_backoff == consumer_module.CLAIM_BUSY_RETRY_SECONDS


def test_durable_idempotency_layer_survives_memory_loss_and_db_errors():
    durable = MagicMock()
    durable.contains.return_value = True
    store = IdempotentStore(durable=durable)
    assert store.contains("evt-old") is True  # known from PostgreSQL

    durable.contains.side_effect = RuntimeError("db down")
    durable.claim.side_effect = RuntimeError("db down")
    durable.mark_processed.side_effect = RuntimeError("db down")
    # No process-local claim: another replica could not see it. Retry later.
    assert store.claim("evt-new", "cv.uploaded") is ClaimResult.IN_FLIGHT
    store.mark_processed("evt-new", "cv.uploaded")  # must not raise
    assert store.contains("evt-new") is True  # memory fast path
    assert store.contains("evt-unknown") is False  # degrade, do not crash


def test_dead_letter_headers_replace_a_stale_source_service():
    from messaging.delivery import _dead_letter_headers

    record = _record("evt-stale", offset=1)
    record.headers = [("event_id", b"evt-stale"), ("x-dlq-source-service", b"api-gateway")]

    headers = _dead_letter_headers(record, "boom", 1, None)

    assert [v for k, v in headers if k == "x-dlq-source-service"] == [b"ai-service"]
