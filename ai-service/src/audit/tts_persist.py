"""Compatibility alias for :mod:`audit.rich_media.tts_clips`."""

import sys

from .rich_media import tts_clips as _implementation

sys.modules[__name__] = _implementation
