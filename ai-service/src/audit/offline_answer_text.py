"""Compatibility alias for :mod:`audit.rich_media.offline_transcription`."""

import sys
from audit.rich_media import offline_transcription as _implementation

sys.modules[__name__] = _implementation
