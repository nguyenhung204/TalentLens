"""Compatibility entrypoint for :mod:`audio.synthesis.assets`."""

import sys

from audio.synthesis import assets as _implementation

if __name__ == "__main__":
    _implementation.main()
else:
    sys.modules[__name__] = _implementation
