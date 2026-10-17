"""Bounded in-memory per-session maps used by the gRPC servicer."""

from __future__ import annotations

import os
import time
from collections import OrderedDict
from typing import Any

# In-memory per-session maps (turn counter, scripted-reading nudge) are cleared
# by GenerateSessionSummary, but abandoned sessions never reach it. Bound them.
SESSION_STATE_MAX_ENTRIES = int(os.environ.get("AI_SESSION_STATE_MAX_ENTRIES", "5000"))
SESSION_STATE_TTL_SECONDS = float(
    os.environ.get("AI_SESSION_STATE_TTL_SECONDS", str(12 * 3600))
)


class ExpiringSessionMap:
    """LRU + TTL bounded ``session_id -> value`` map (caller provides locking).

    Entries expire ``ttl_seconds`` after their last write and the least
    recently written entries are evicted beyond ``max_entries``. The TTL is far
    longer than any interview so live sessions never lose their turn counter.
    """

    def __init__(self, *, max_entries: int, ttl_seconds: float) -> None:
        self._max_entries = max(1, int(max_entries))
        self._ttl_seconds = float(ttl_seconds)
        self._items: OrderedDict[str, tuple[float, Any]] = OrderedDict()

    def _expire(self, now: float) -> None:
        while self._items:
            key, (written_at, _value) = next(iter(self._items.items()))
            if now - written_at <= self._ttl_seconds:
                break
            self._items.pop(key, None)

    def get(self, key: str, default: Any = None) -> Any:
        now = time.monotonic()
        self._expire(now)
        item = self._items.get(key)
        return default if item is None else item[1]

    def __setitem__(self, key: str, value: Any) -> None:
        now = time.monotonic()
        self._items.pop(key, None)
        self._items[key] = (now, value)
        self._expire(now)
        while len(self._items) > self._max_entries:
            self._items.popitem(last=False)

    def pop(self, key: str, default: Any = None) -> Any:
        item = self._items.pop(key, None)
        return default if item is None else item[1]

    def __contains__(self, key: object) -> bool:
        return self.get(key) is not None  # type: ignore[arg-type]

    def __len__(self) -> int:
        self._expire(time.monotonic())
        return len(self._items)


def new_session_map() -> ExpiringSessionMap:
    return ExpiringSessionMap(
        max_entries=SESSION_STATE_MAX_ENTRIES,
        ttl_seconds=SESSION_STATE_TTL_SECONDS,
    )
