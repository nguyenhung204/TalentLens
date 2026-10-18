"""Data types for recorded-answer assembly."""

from __future__ import annotations

from concurrent.futures import Future
from dataclasses import dataclass, field
from typing import Any

# Hard cap on one assembled answer: 35 minutes of PCM16 / 16 kHz / mono
# (longer than the whole 30-minute interview). Protects disk + the offline
# STT job from a runaway or malicious stream.
ASSEMBLY_SAMPLE_RATE_HZ = 16_000
ASSEMBLY_BYTES_PER_SAMPLE = 2
ASSEMBLY_MAX_SECONDS = 35 * 60
MAX_ASSEMBLY_BYTES = ASSEMBLY_MAX_SECONDS * ASSEMBLY_SAMPLE_RATE_HZ * ASSEMBLY_BYTES_PER_SAMPLE


@dataclass
class AudioAssemblyState:
    """Tracks the state of audio chunk assembly for a single answer recording.

    Attributes:
        session_id: The interview session identifier.
        question_id: The question being answered.
        user_id: The user who is recording.
        temp_file_path: Local temp file accumulating chunks.
        total_bytes_written: Total bytes written to temp file.
        chunk_count: Number of chunks received.
        started_at: Timestamp when assembly started.
        completed: Whether assembly is finished.
        minio_path: Set after successful upload to MinIO.
        cadence: Optional speech-cadence integrity summary for this turn.
    """

    session_id: str
    question_id: str
    user_id: str
    turn_id: str = ""
    temp_file_path: str = ""
    total_bytes_written: int = 0
    chunk_count: int = 0
    started_at: float = 0.0
    completed: bool = False
    minio_path: str | None = None
    cadence: dict[str, Any] | None = None
    language: str | None = None
    # Fraction of rail-pinned (clipped) samples in the assembled answer, if measured.
    clip_ratio: float | None = None
    # True when clip_ratio crossed the flag threshold (STT is low-confidence).
    clipped: bool = False
    # Declared uplink container (x-audio-format): "pcm" | "webm" | None (legacy).
    input_format: str | None = None
    # Byte offsets in the temp file where a chunk began with a container
    # header (MediaRecorder restarts inside one answer → several segments).
    container_offsets: list[int] = field(default_factory=list)
    # Session STT hotwords (x-stt-hotwords) for the offline re-transcription.
    hotwords: list[str] = field(default_factory=list)
    # Live STT confidence summary (contract P5), published on audio.assembled.
    stt_confidence: dict[str, Any] | None = None


@dataclass
class AudioAssemblyResult:
    """Returned after audio assembly and MinIO upload completes.

    Attributes:
        session_id: The interview session identifier.
        question_id: The question that was answered.
        minio_path: The MinIO storage path (e.g., s3://bucket/users/{userId}/audio/{sessionId}/{questionId}.wav).
        duration_ms: Time taken for the assembly process in milliseconds.
        file_size_bytes: Size of the uploaded audio file in bytes.
        kafka_published: True when audio.assembled was published (or no producer).
            While ``publish_future`` is pending this is provisional (False).
        offline_transcript: Best-effort full-utterance offline STT for report write-back.
            Filled in by the background job (not available on return).
        publish_future: Set when offline STT + the audio.assembled publish were
            handed to the background executor; resolves to ``kafka_published``.
    """

    session_id: str
    question_id: str
    minio_path: str
    duration_ms: int
    file_size_bytes: int
    kafka_published: bool = False
    offline_transcript: str | None = None
    publish_future: Future | None = None


class AudioAssemblyError(Exception):
    """Raised when audio assembly fails permanently (after all retries)."""

    pass


class AudioAssemblyLimitExceeded(AudioAssemblyError):
    """Raised when an assembly would grow past MAX_ASSEMBLY_BYTES."""
