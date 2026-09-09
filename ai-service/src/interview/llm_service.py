"""Compatibility alias for :mod:`interview.application.service`."""

import sys

from .application import service as _implementation

sys.modules[__name__] = _implementation
