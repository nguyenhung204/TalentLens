"""Compatibility alias for :mod:`audio.synthesis.service`.

New application code should import ``TTSService`` from ``audio.synthesis``.
"""

import sys

from audio.synthesis import service as _implementation

sys.modules[__name__] = _implementation
