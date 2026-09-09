"""Compatibility alias for :mod:`audit.proctoring.technical_signals`."""

import sys
from audit.proctoring import technical_signals as _implementation

sys.modules[__name__] = _implementation
