"""Compatibility alias for :mod:`cv_analysis.application.analysis_service`."""

import sys
from .application import analysis_service as _implementation

sys.modules[__name__] = _implementation
