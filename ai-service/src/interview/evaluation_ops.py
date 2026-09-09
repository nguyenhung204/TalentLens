"""Compatibility alias for :mod:`interview.evaluation.prompts`."""

import sys

from .evaluation import prompts as _implementation

sys.modules[__name__] = _implementation
