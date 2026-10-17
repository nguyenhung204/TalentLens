"""Messaging package - Kafka consumer and producer for AI Service event processing.

Exports resolve lazily so the slim worker images can import
``messaging.delivery`` / ``messaging.serialization`` without pulling in the
CV/JD handlers and their dependencies.
"""

from typing import Any

__all__ = [
    "AIKafkaConsumer",
    "AIKafkaProducer",
]


def __getattr__(name: str) -> Any:
    if name == "AIKafkaConsumer":
        from .consumer import AIKafkaConsumer

        return AIKafkaConsumer
    if name == "AIKafkaProducer":
        from .producer import AIKafkaProducer

        return AIKafkaProducer
    raise AttributeError(name)
