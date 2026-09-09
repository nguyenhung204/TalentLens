"""Compatibility alias for :mod:`infrastructure.settings`."""

import sys
from infrastructure import settings as _implementation

sys.modules[__name__] = _implementation
