"""Lazy public facade for concrete transcription engines."""

from __future__ import annotations

from importlib import import_module
from typing import Any

__all__ = ["StubTranscriptionEngine", "WhisperTranscriptionEngine"]

_EXPORTS = {
    "StubTranscriptionEngine": (".stub", "StubTranscriptionEngine"),
    "WhisperTranscriptionEngine": (".whisper", "WhisperTranscriptionEngine"),
}


def __getattr__(name: str) -> Any:
    target = _EXPORTS.get(name)
    if target is None:
        raise AttributeError(name)
    module_name, attribute_name = target
    value = getattr(import_module(module_name, __name__), attribute_name)
    globals()[name] = value
    return value
