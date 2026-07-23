"""Core types for the transcription package."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass


@dataclass
class TranscriptionSegment:
    """A partial or final transcription result from the engine."""

    text: str
    is_final: bool
    detected_language: str = "unknown"  # "vi", "en", or "unknown"


class TranscriptionEngine(ABC):
    """Abstract interface for a transcription engine."""

    @abstractmethod
    def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
        """Feed an audio chunk; return any available segments (may be empty)."""
        ...

    @abstractmethod
    def finalize(self) -> list[TranscriptionSegment]:
        """Flush buffered audio and return final segments."""
        ...

    @abstractmethod
    def reset(self) -> None:
        """Reset engine state for a new transcription session."""
        ...
