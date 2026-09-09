"""Compatibility alias for :mod:`interview.evaluation.critic`."""

import sys

from .evaluation import critic as _implementation

sys.modules[__name__] = _implementation
