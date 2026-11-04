from __future__ import annotations

from unittest.mock import patch
from uuid import UUID

from audit.rich_media.offline_transcription import (
    publish_offline_ready,
    drops_live_sentence,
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


# --- never lose candidate content to a shorter offline transcript -------------
# Regression: e2e (en) live had 2 sentences, offline whisper heard only the
# second; the 60% length tolerance let the shorter offline text replace the
# stored answer and the first sentence vanished from evaluation/report.
LIVE_TWO_SENTENCES = (
    "I am the candidate interviewing for the software engineering role. "
    "I have extensive experience building scalable microservices with Node.js "
    "and PostgreSQL databases."
)
OFFLINE_SECOND_ONLY = (
    "I have extensive experience building scalable microservices with Node.js "
    "and PostgreSQL databases."
)


def test_shorter_offline_never_replaces_live_answer() -> None:
    assert not should_prefer_offline(LIVE_TWO_SENTENCES, OFFLINE_SECOND_ONLY)


def test_offline_wording_cleanup_of_the_same_sentence_is_still_preferred() -> None:
    live = "I built a cache with redis for sessions and rate limits"
    assert should_prefer_offline(live, "I built a cache with redis for sessions and limits")


def test_offline_dropping_a_short_live_sentence_is_rejected() -> None:
    live = "I led the migration to Kubernetes last year. Thank you."
    assert not should_prefer_offline(live, "I led the migration to Kubernetes last year")


def test_offline_deduplicating_repeated_live_sentences_is_not_a_loss() -> None:
    live = (
        "Tôi có 5 năm kinh nghiệm phát triển backend.\n"
        "Tôi có 5 năm kinh nghiệm phát triển backend."
    )
    assert should_prefer_offline(live, "Tôi có 5 năm kinh nghiệm phát triển backend.")


def test_drops_live_sentence_ignores_the_dot_inside_node_js() -> None:
    live = "I use Node.js and PostgreSQL daily"
    assert not drops_live_sentence(live, "I use Node.js and PostgreSQL daily")


def test_offline_at_least_as_long_is_still_preferred() -> None:
    live = "I built a cache with redis for sessions"
    assert should_prefer_offline(live, "I built a cache with Redis for user sessions")
