"""Compatibility alias for :mod:`audio.recording.stream`."""

import sys

from audio.recording import stream as _implementation

sys.modules[__name__] = _implementation
