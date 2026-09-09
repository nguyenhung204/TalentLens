"""Compatibility alias for :mod:`audio.recording.assembler`."""

import sys

from .recording import assembler as _implementation

sys.modules[__name__] = _implementation
