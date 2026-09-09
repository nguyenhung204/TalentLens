"""Compatibility alias for :mod:`audit.integrity.vision`."""

import sys
from audit.integrity import vision as _implementation

sys.modules[__name__] = _implementation
