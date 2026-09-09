"""Compatibility entrypoint for :mod:`audit.rich_media.worker`."""

import sys
from audit.rich_media import worker as _implementation

if __name__ == "__main__":
    _implementation.main()
else:
    sys.modules[__name__] = _implementation
