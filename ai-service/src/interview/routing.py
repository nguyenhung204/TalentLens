"""Compatibility alias for :mod:`interview.turn_routing.service`.

New code should import from ``interview.turn_routing``.
"""

import sys
from .turn_routing import service as _implementation

sys.modules[__name__] = _implementation
