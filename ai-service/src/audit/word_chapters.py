"""Compatibility alias for :mod:`audit.rich_media.chapters`."""

import sys
from audit.rich_media import chapters as _implementation

sys.modules[__name__] = _implementation
