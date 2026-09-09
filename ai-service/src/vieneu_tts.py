"""Compatibility alias for :mod:`audio.synthesis.engines.vieneu`."""

import sys

from audio.synthesis.engines import vieneu as _implementation

sys.modules[__name__] = _implementation
