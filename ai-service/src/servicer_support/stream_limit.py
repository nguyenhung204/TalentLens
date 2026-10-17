"""Admission limit for concurrent ``StreamAudio`` RPCs (``STT_MAX_STREAMS``).

Every live interview holds one StreamAudio stream (and a gRPC pool thread) for
minutes. Above the configured limit a new stream is refused immediately with
``RESOURCE_EXHAUSTED`` instead of silently degrading every session's STT. The
default 0 disables the limit (behaviour unchanged).
"""

from __future__ import annotations

import logging
import os
import threading

logger = logging.getLogger(__name__)


def stt_max_streams() -> int:
    raw = os.environ.get("STT_MAX_STREAMS", "").strip()
    if not raw:
        return 0
    try:
        return max(0, int(raw))
    except ValueError:
        logger.warning("Invalid STT_MAX_STREAMS=%r; limit disabled", raw)
        return 0


class StreamSlotLimiter:
    """Counts active streams; ``limit <= 0`` never refuses."""

    def __init__(self, limit: int = 0) -> None:
        self.limit = max(0, int(limit))
        self._lock = threading.Lock()
        self._active = 0

    @property
    def active(self) -> int:
        with self._lock:
            return self._active

    def try_acquire(self) -> bool:
        with self._lock:
            if self.limit and self._active >= self.limit:
                return False
            self._active += 1
            return True

    def release(self) -> None:
        with self._lock:
            if self._active > 0:
                self._active -= 1
