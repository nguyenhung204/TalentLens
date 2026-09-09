"""Compatibility alias for :mod:`interview.evaluation.session`."""

import sys

from .evaluation import session as _implementation

sys.modules[__name__] = _implementation
