"""Compatibility alias for :mod:`audio.transcription.engines.model_loader`."""

import sys

from .engines import model_loader as _implementation

sys.modules[__name__] = _implementation
