"""Compatibility alias for :mod:`audio.transcription.engines.stub`."""

import sys

from .engines import stub as _implementation

sys.modules[__name__] = _implementation
