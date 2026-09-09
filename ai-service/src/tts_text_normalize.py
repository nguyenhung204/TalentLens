"""Compatibility alias for :mod:`audio.synthesis.text_normalization`."""

import sys

from audio.synthesis import text_normalization as _implementation

sys.modules[__name__] = _implementation
