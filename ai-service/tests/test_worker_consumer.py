"""H3/H5: audit workers never skip a failed session event."""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from typing import Any
from unittest.mock import MagicMock

import pytest
from kafka.structs import TopicPartition

from messaging.delivery import RetryPolicy
from messaging.errors import PermanentMessageError
from messaging.serialization import JsonValueDeserializer
from messaging.worker_consumer import SettledWorkerConsumer, unwrap_session_event


@dataclass
class Record:
    value: Any
    topic: str = "session.completed"
    partition: int = 0
    offset: int = 12
    headers: list = field(default_factory=list)
    key: bytes | None = b"sess-1"


def _worker(handle, attempts: int = 3) -> SettledWorkerConsumer:
    worker = SettledWorkerConsumer(
        name="test-worker",
        topics=["session.completed"],
        group_id="g",
        brokers="localhost:9092",
        handle=handle,
        stop_event=threading.Event(),
        max_poll_interval_ms=60_000,
        policy=RetryPolicy(max_attempts=attempts, backoff_base_seconds=0.0, backoff_max_seconds=0.0),
    )
    worker.consumer = MagicMock()
    worker.dead_letter_producer = MagicMock()
    return worker


def _committed(kafka: MagicMock) -> list[int]:
    return [meta.offset for c in kafka.commit.call_args_list for meta in c.args[0].values()]


def test_failed_audit_rewinds_and_never_commits_past_it():
    worker = _worker(MagicMock(side_effect=RuntimeError("db down")))
    assert worker.process(Record({"sessionId": "s1"})) is False
    worker.consumer.commit.assert_not_called()
    worker.consumer.seek.assert_called_once_with(TopicPartition("session.completed", 0), 12)


def test_audit_retried_then_dead_lettered_and_committed():
    worker = _worker(MagicMock(side_effect=RuntimeError("db down")), attempts=2)
    record = Record({"sessionId": "s1"})
    assert [worker.process(record), worker.process(record)] == [False, True]
    kwargs = worker.dead_letter_producer.publish_raw.call_args.kwargs
    assert kwargs["topic"] == "session.completed.dlq"
    assert _committed(worker.consumer) == [13]


def test_success_commits_exact_offset():
    worker = _worker(MagicMock())
    assert worker.process(Record({"sessionId": "s1"})) is True
    assert _committed(worker.consumer) == [13]


def test_poison_json_goes_to_dlq_without_running_handler():
    handle = MagicMock()
    worker = _worker(handle)
    value = JsonValueDeserializer().deserialize("session.completed", [], b"\xff\xfe")
    assert worker.process(Record(value)) is True
    handle.assert_not_called()
    assert worker.dead_letter_producer.publish_raw.call_args.kwargs["value"] == b"\xff\xfe"


def test_poll_waits_backoff_and_repolls_same_record():
    handle = MagicMock(side_effect=[RuntimeError("x"), None])
    worker = _worker(handle)
    record = Record({"sessionId": "s1"})
    worker.consumer.poll.return_value = {TopicPartition("session.completed", 0): [record]}
    worker.poll_once()
    worker.poll_once()
    assert handle.call_count == 2
    assert _committed(worker.consumer) == [13]


def test_unwrap_session_event_envelopes():
    assert unwrap_session_event({"payload": {"sessionId": "a", "x": 1}})[0] == "a"
    assert unwrap_session_event({"session_id": "b"})[0] == "b"
    assert unwrap_session_event(None) == (None, {})


def test_integrity_worker_rejects_event_without_session_id(monkeypatch):
    from audit.integrity import worker as integrity

    monkeypatch.setenv("MINIO_ACCESS_KEY", "test-access")
    monkeypatch.setenv("MINIO_SECRET_KEY", "test-secret")
    monkeypatch.setattr(integrity, "VoiceprintAuditor", MagicMock())
    audit_worker = integrity.IntegrityAuditWorker()
    with pytest.raises(PermanentMessageError):
        audit_worker._handle_message(Record({"payload": {}}))


def test_rich_media_worker_db_failure_is_raised_for_retry(monkeypatch):
    from audit.rich_media import worker as rich

    monkeypatch.setenv("MINIO_ACCESS_KEY", "test-access")
    monkeypatch.setenv("MINIO_SECRET_KEY", "test-secret")
    monkeypatch.setattr(rich, "_db_connect", MagicMock(side_effect=RuntimeError("db down")))
    media_worker = rich.RichMediaWorker()
    with pytest.raises(RuntimeError):
        media_worker._handle_message(Record({"sessionId": "s1"}))
    with pytest.raises(PermanentMessageError):
        media_worker._handle_message(Record({}))


def test_workers_require_storage_credentials(monkeypatch):
    from audit.object_storage import minio_client_from_env

    monkeypatch.delenv("MINIO_ACCESS_KEY", raising=False)
    with pytest.raises(RuntimeError, match="MINIO_ACCESS_KEY"):
        minio_client_from_env()
