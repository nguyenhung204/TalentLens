"""Kafka events for recorded-answer assembly (audio.assembled / failed)."""

from __future__ import annotations

import logging
from typing import Any

from .models import AudioAssemblyResult, AudioAssemblyState

logger = logging.getLogger(__name__)

AUDIO_ASSEMBLED_TOPIC = "audio.assembled"
AUDIO_ASSEMBLY_FAILED_TOPIC = "audio_assembly_failed"


def publish_assembled_event(
    kafka_producer: Any | None,
    state: AudioAssemblyState,
    result: AudioAssemblyResult,
) -> bool:
    """Publish audio.assembled event to Kafka.

    Returns:
        True if published successfully, or if no producer is configured
        (local/dev). False when a producer exists but publish fails.
    """
    if kafka_producer is None:
        logger.warning("No Kafka producer configured; skipping audio.assembled event")
        return True

    payload = {
        "event_type": "audio.assembled",
        "session_id": state.session_id,
        "question_id": state.question_id,
        "turn_id": state.turn_id,
        "user_id": state.user_id,
        "minio_path": result.minio_path,
        "duration_ms": result.duration_ms,
        "file_size_bytes": result.file_size_bytes,
    }
    if state.cadence:
        payload["cadence"] = state.cadence
    if result.offline_transcript:
        payload["offline_transcript"] = result.offline_transcript
    if state.language:
        payload["language"] = state.language
    if state.clip_ratio is not None:
        payload["clip_ratio"] = state.clip_ratio
        payload["clipped"] = state.clipped
    stt = dict(state.stt_confidence or {})
    hotwords = [str(word) for word in (getattr(state, "hotwords", None) or []) if word]
    if hotwords:
        # Persisted by the gateway under feedback.stt.hotwords so the
        # rich-media worker re-transcribes with the same session hotwords.
        stt["hotwords"] = hotwords
    if stt:
        payload["stt"] = stt

    try:
        kafka_producer.publish(
            topic=AUDIO_ASSEMBLED_TOPIC,
            payload=payload,
            key=state.session_id,
        )
        return True
    except Exception as e:
        logger.error(
            f"Failed to publish audio.assembled event: "
            f"session={state.session_id}, error={e}"
        )
        return False


def publish_failure_event(
    kafka_producer: Any | None,
    state: AudioAssemblyState,
    error_message: str,
) -> None:
    """Publish audio_assembly_failed event to Kafka.

    Args:
        state: The assembly state with session context.
        error_message: Description of the failure.
    """
    if kafka_producer is None:
        logger.warning("No Kafka producer configured; skipping audio_assembly_failed event")
        return

    payload = {
        "event_type": "audio_assembly_failed",
        "session_id": state.session_id,
        "question_id": state.question_id,
        "user_id": state.user_id,
        "error": error_message,
        "chunk_count": state.chunk_count,
        "total_bytes_written": state.total_bytes_written,
    }

    try:
        kafka_producer.publish(
            topic=AUDIO_ASSEMBLY_FAILED_TOPIC,
            payload=payload,
            key=state.session_id,
        )
    except Exception as e:
        logger.error(
            f"Failed to publish audio_assembly_failed event: "
            f"session={state.session_id}, error={e}"
        )
