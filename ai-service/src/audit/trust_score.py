"""Compatibility alias for :mod:`audit.integrity.scoring`."""

import sys
from audit.integrity import scoring as _implementation

sys.modules[__name__] = _implementation
