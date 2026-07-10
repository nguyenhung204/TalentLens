"""Messaging package - Kafka consumer and producer for AI Service event processing."""

from .consumer import AIKafkaConsumer
from .producer import AIKafkaProducer

__all__ = [
    "AIKafkaConsumer",
    "AIKafkaProducer",
]
