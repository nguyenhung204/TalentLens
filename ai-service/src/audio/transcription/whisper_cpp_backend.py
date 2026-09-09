"""Compatibility alias for :mod:`audio.transcription.engines.whisper_cpp`."""

import sys

from .engines import whisper_cpp as _implementation

sys.modules[__name__] = _implementation
