"""Compatibility alias for :mod:`interview.evaluation.quote_alignment`."""

import sys

from .evaluation import quote_alignment as _implementation

sys.modules[__name__] = _implementation
