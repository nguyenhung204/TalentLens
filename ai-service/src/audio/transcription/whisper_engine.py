"""Compatibility alias for :mod:`audio.transcription.engines.whisper`."""

import sys

from .engines import whisper as _implementation

sys.modules[__name__] = _implementation
