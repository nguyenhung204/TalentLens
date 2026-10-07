from __future__ import annotations

from unittest.mock import patch
from uuid import UUID

from audit.rich_media.offline_transcription import (
    publish_offline_ready,
    should_prefer_offline,
)


@patch("kafka.KafkaProducer")
def test_offline_ready_has_kafka_event_id(mock_producer) -> None:
    publish_offline_ready("session-1")

    _topic, kwargs = mock_producer.return_value.send.call_args
    event_id = kwargs["headers"][0][1].decode("utf-8")
    assert kwargs["headers"] == [("event_id", event_id.encode("utf-8"))]
    assert kwargs["value"]["event_id"] == event_id
    UUID(event_id)


def test_offline_transcript_rejects_generic_or_unrelated_hallucinations() -> None:
    live = "GWWTT has three parts and signature"
    assert not should_prefer_offline(
        live,
        "Please subscribe for more videos",
    )
    assert not should_prefer_offline(live, "I developed APIs with NestJS")
    assert should_prefer_offline(live, "GWWTT has three parts including a signature")
