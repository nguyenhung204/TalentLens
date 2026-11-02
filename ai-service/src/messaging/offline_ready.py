"""Best-effort Kafka emit of ``stt.offline.ready`` (Temporal offline-transcript gate)."""

from __future__ import annotations

import json
import logging
import os
import uuid
from typing import Any

from kafka.serializer import Serializer

logger = logging.getLogger("audit.rich_media.offline_transcription")

_OFFLINE_READY_TOPIC = "stt.offline.ready"


class JsonValueSerializer(Serializer):
    """Kafka-python 3.x-compatible JSON value serializer."""

    def serialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: Any,
    ) -> bytes | None:
        del topic, headers
        return json.dumps(data).encode("utf-8") if data is not None else None


def publish_offline_ready(session_id: str) -> None:
    """Best-effort Kafka emit for Temporal offline gate."""
    brokers = os.environ.get("KAFKA_BROKERS", "kafka:9092")
    try:
        from kafka import KafkaProducer

        producer = KafkaProducer(
            bootstrap_servers=brokers.split(","),
            value_serializer=JsonValueSerializer(),
        )
        payload = {
            "event_type": "stt.offline.ready",
            "sessionId": session_id,
            "session_id": session_id,
        }
        event_id = str(uuid.uuid4())
        payload["event_id"] = event_id
        producer.send(
            _OFFLINE_READY_TOPIC,
            key=session_id.encode("utf-8"),
            value=payload,
            headers=[("event_id", event_id.encode("utf-8"))],
        )
        producer.flush(timeout=5)
        producer.close(timeout=5)
        logger.info("Published %s for session=%s", _OFFLINE_READY_TOPIC, session_id)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Failed to publish %s session=%s: %s", _OFFLINE_READY_TOPIC, session_id, exc)
