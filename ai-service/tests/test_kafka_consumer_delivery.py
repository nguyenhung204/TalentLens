"""Delivery guarantees of AIKafkaConsumer: no skipped failures, retry, DLQ."""

from __future__ import annotations

from dataclasses import dataclass, field
from unittest.mock import MagicMock, patch

from kafka.structs import TopicPartition

import messaging.consumer as consumer_module
from infrastructure.idempotent_store import IdempotentStore
from messaging.consumer import AIKafkaConsumer


@dataclass
class Record:
    topic: str
    value: dict
    headers: list = field(default_factory=list)
    offset: int = 0
    partition: int = 0


def _record(event_id: str, offset: int, topic: str = "cv.uploaded") -> Record:
    return Record(
        topic=topic,
        value={"userId": "u", "fileId": "f", "minioPath": "p"},
        headers=[("event_id", event_id.encode())],
        offset=offset,
        partition=3,
    )


def _consumer(producer: MagicMock | None = None) -> AIKafkaConsumer:
    consumer = AIKafkaConsumer(
        brokers="localhost:9092",
        idempotent_store=IdempotentStore(),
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
    producer.publish.assert_called_once()
    kwargs = producer.publish.call_args.kwargs
    assert kwargs["topic"] == "cv.uploaded.dlq"
    assert kwargs["payload"]["original_offset"] == 7
    assert kwargs["payload"]["payload"] == record.value
    assert "bad payload" in kwargs["payload"]["error"]
    assert _committed_offsets(kafka) == [8]


def test_dead_letter_falls_back_to_log_when_dlq_publish_fails(monkeypatch, caplog):
    monkeypatch.setattr(consumer_module, "MAX_HANDLER_ATTEMPTS", 1)
    producer = MagicMock()
    producer.publish.side_effect = RuntimeError("topic missing")
    consumer = _consumer(producer)

    with patch.object(consumer, "_handle_cv_uploaded", side_effect=ValueError("bad")):
        with caplog.at_level("ERROR"):
            assert consumer._process_message(_record("evt-x", offset=1)) is True

    assert "DEAD-LETTER" in caplog.text
    assert '"minioPath": "p"' in caplog.text
    assert _committed_offsets(consumer._consumer) == [2]


def test_durable_idempotency_layer_survives_memory_loss_and_db_errors():
    durable = MagicMock()
    durable.contains.return_value = True
    store = IdempotentStore(durable=durable)
    assert store.contains("evt-old") is True  # known from PostgreSQL

    durable.contains.side_effect = RuntimeError("db down")
    durable.mark_processed.side_effect = RuntimeError("db down")
    store.mark_processed("evt-new", "cv.uploaded")  # must not raise
    assert store.contains("evt-new") is True  # memory fast path
    assert store.contains("evt-unknown") is False  # degrade, do not crash
