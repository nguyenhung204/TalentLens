"""Real-time audio transcription (whisper.cpp / pywhispercpp) — public facade.

Architecture:
    TranscriptionService uses a TranscriptionEngine abstraction that allows
    plugging in WhisperTranscriptionEngine or StubTranscriptionEngine.

Requirements validated: 5.3, 5.4
"""

from __future__ import annotations

from .config import SUPPORTED_LANGUAGES, StreamConfig
from .decoder import IncrementalContainerDecoder
from .device import cuda_is_available, resolve_device_and_compute_type
from .format import detect_audio_format
from .hypothesis import is_degenerate_hypothesis
from .service import TranscriptionService
from .stub_engine import StubTranscriptionEngine
from .types import TranscriptionEngine, TranscriptionSegment
from .whisper_engine import WhisperTranscriptionEngine

# Backward-compatible private aliases used by existing unit-test patches.
_cuda_is_available = cuda_is_available
_IncrementalContainerDecoder = IncrementalContainerDecoder

__all__ = [
    "SUPPORTED_LANGUAGES",
    "StreamConfig",
    "TranscriptionEngine",
    "TranscriptionSegment",
    "TranscriptionService",
    "StubTranscriptionEngine",
    "WhisperTranscriptionEngine",
    "IncrementalContainerDecoder",
    "detect_audio_format",
    "is_degenerate_hypothesis",
    "resolve_device_and_compute_type",
    "_cuda_is_available",
    "_IncrementalContainerDecoder",
]
