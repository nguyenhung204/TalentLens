"""Kafka-python 3.x serializer implementations shared by AI messaging.

Shared by the AI Kafka consumer and the integrity / rich-media workers. The
value deserializer never raises: kafka-python runs it inside ``poll()``, where
an exception aborts the whole fetch and the same poison record is fetched
again forever. Undecodable bytes come back as :class:`UndecodableValue` so the
consumer can dead-letter the record and move on.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from kafka.serializer import Deserializer, Serializer


@dataclass(frozen=True)
class UndecodableValue:
    """Marker for a record whose value is not valid UTF-8 JSON.

    ``raw`` keeps the original bytes so the record can be dead-lettered
    unchanged; ``reason`` names the decode failure (never the content).
    """

    raw: bytes
    reason: str


class JsonValueSerializer(Serializer):
    """JSON-encode values; ``bytes`` pass through (dead-letter republish)."""

    def serialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: Any,
    ) -> bytes | None:
        del topic, headers
        if data is None:
            return None
        if isinstance(data, (bytes, bytearray)):
            return bytes(data)
        return json.dumps(data).encode("utf-8")


class Utf8KeySerializer(Serializer):
    """UTF-8 encode string keys; ``bytes`` keys pass through unchanged."""

    def serialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: str | bytes | None,
    ) -> bytes | None:
        del topic, headers
        if not data:
            return None
        if isinstance(data, (bytes, bytearray)):
            return bytes(data)
        return data.encode("utf-8")


class JsonValueDeserializer(Deserializer):
    """Decode JSON values; undecodable input yields :class:`UndecodableValue`."""

    def deserialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: bytes | None,
    ) -> object:
        del topic, headers
        if not data:
            return None
        try:
            return json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            # json.JSONDecodeError is a ValueError; its message carries only
            # the position, never the payload text.
            return UndecodableValue(raw=bytes(data), reason=f"{type(exc).__name__}: {exc}")
