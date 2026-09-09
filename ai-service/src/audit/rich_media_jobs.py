"""Compatibility alias for :mod:`audit.rich_media.jobs`."""

import sys
from audit.rich_media import jobs as _implementation

sys.modules[__name__] = _implementation
