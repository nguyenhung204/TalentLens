"""Public facade for the real-time transcription domain.

The facade is lazy so importing ``audio.transcription.assets`` does not load
PyAV, ONNX Runtime, or Whisper before asset preflight has completed.
"""

from __future__ import annotations

from importlib import import_module
from typing import Any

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

_EXPORTS = {
    "SUPPORTED_LANGUAGES": (".config", "SUPPORTED_LANGUAGES"),
    "StreamConfig": (".config", "StreamConfig"),
    "TranscriptionEngine": (".types", "TranscriptionEngine"),
    "TranscriptionSegment": (".types", "TranscriptionSegment"),
    "TranscriptionService": (".service", "TranscriptionService"),
    "StubTranscriptionEngine": (".engines", "StubTranscriptionEngine"),
    "WhisperTranscriptionEngine": (".engines", "WhisperTranscriptionEngine"),
    "IncrementalContainerDecoder": (".decoder", "IncrementalContainerDecoder"),
    "detect_audio_format": (".format", "detect_audio_format"),
    "is_degenerate_hypothesis": (".hypothesis", "is_degenerate_hypothesis"),
    "cuda_is_available": (".device", "cuda_is_available"),
    "resolve_device_and_compute_type": (".device", "resolve_device_and_compute_type"),
    "_cuda_is_available": (".device", "cuda_is_available"),
    "_IncrementalContainerDecoder": (".decoder", "IncrementalContainerDecoder"),
}


def __getattr__(name: str) -> Any:
    target = _EXPORTS.get(name)
    if target is None:
        raise AttributeError(name)
    module_name, attribute_name = target
    value = getattr(import_module(module_name, __name__), attribute_name)
    globals()[name] = value
    return value
