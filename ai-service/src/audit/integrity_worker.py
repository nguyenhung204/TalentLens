"""Compatibility entrypoint for :mod:`audit.integrity.worker`."""

import sys
from audit.integrity import worker as _implementation

if __name__ == "__main__":
    _implementation.main()
else:
    sys.modules[__name__] = _implementation
