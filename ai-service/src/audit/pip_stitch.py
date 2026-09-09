"""Compatibility alias for :mod:`audit.rich_media.stitching`."""

import sys
from audit.rich_media import stitching as _implementation

sys.modules[__name__] = _implementation
