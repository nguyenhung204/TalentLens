"""Compatibility alias for :mod:`audio.synthesis.engines.piper`."""

import sys

from audio.synthesis.engines import piper as _implementation

sys.modules[__name__] = _implementation
