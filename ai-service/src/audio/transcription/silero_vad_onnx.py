"""Compatibility alias for :mod:`audio.transcription.vad.silero`."""

import sys

from .vad import silero as _implementation

sys.modules[__name__] = _implementation
