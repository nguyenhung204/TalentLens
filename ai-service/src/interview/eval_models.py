"""Compatibility alias for :mod:`interview.evaluation.models`."""

import sys

from .evaluation import models as _implementation

sys.modules[__name__] = _implementation
