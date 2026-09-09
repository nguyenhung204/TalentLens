"""Compatibility alias for :mod:`audit.integrity.voice`."""

import sys
from audit.integrity import voice as _implementation

sys.modules[__name__] = _implementation
