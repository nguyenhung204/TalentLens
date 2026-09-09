"""Compatibility alias for the section-oriented CV analysis service."""

import sys
from .application import section_analysis_service as _implementation

sys.modules[__name__] = _implementation
