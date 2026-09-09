"""Compatibility alias for :mod:`audit.integrity.artifacts`."""

import sys
from audit.integrity import artifacts as _implementation

sys.modules[__name__] = _implementation
