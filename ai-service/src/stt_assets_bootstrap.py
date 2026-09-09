"""Compatibility entrypoint for :mod:`audio.transcription.assets`."""

import sys

from audio.transcription import assets as _implementation

if __name__ == "__main__":
    _implementation.main()
else:
    sys.modules[__name__] = _implementation
