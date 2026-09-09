"""Compatibility alias for :mod:`infrastructure.observability`."""

import sys
from infrastructure import observability as _implementation

sys.modules[__name__] = _implementation
