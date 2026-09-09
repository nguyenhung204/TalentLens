"""Lazy public facade for speech-synthesis provider adapters."""

from __future__ import annotations

from importlib import import_module
from typing import Any

__all__ = ["PiperTTSEngine", "VieNeuTTSEngine"]

_EXPORTS = {
    "PiperTTSEngine": (".piper", "PiperTTSEngine"),
    "VieNeuTTSEngine": (".vieneu", "VieNeuTTSEngine"),
}


def __getattr__(name: str) -> Any:
    target = _EXPORTS.get(name)
    if target is None:
        raise AttributeError(name)
    module_name, attribute_name = target
    value = getattr(import_module(module_name, __name__), attribute_name)
    globals()[name] = value
    return value
