"""Kafka-python 3.x serializer implementations shared by AI messaging."""

from __future__ import annotations

import json
from typing import Any

from kafka.serializer import Deserializer, Serializer


class JsonValueSerializer(Serializer):
    def serialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: Any,
    ) -> bytes | None:
        del topic, headers
        return json.dumps(data).encode("utf-8") if data is not None else None


class Utf8KeySerializer(Serializer):
    def serialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: str | None,
    ) -> bytes | None:
        del topic, headers
        return data.encode("utf-8") if data else None


class JsonValueDeserializer(Deserializer):
    def deserialize(
        self,
        topic: str,
        headers: list[tuple[str, bytes]],
        data: bytes | None,
    ) -> object:
        del topic, headers
        return json.loads(data.decode("utf-8")) if data else None
