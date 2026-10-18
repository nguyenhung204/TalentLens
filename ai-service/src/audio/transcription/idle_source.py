"""Chunk source that reports wall-clock gaps in a live audio uplink.

The gRPC request iterator blocks until the next chunk, so the stream loop
cannot notice that the client went quiet on the wire. ``IdleAwareChunks``
reads the iterator on a helper thread and, between chunks, yields
``IDLE`` once per gap of at least ``idle_seconds`` so the loop can close a
pending utterance (see ``finalize_idle_utterance``). While chunks keep
arriving faster than the threshold nothing extra is yielded, so the regular
endpointing path is unchanged.
"""

from __future__ import annotations

import logging
import queue
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from typing import Any

logger = logging.getLogger(__name__)

#: Sentinel yielded once per uplink gap of at least ``idle_seconds``.
IDLE = object()
_END = object()
#: Upper bound on how often the gap is re-checked.
MAX_POLL_SECONDS = 0.25


class _PumpError:
    def __init__(self, error: BaseException) -> None:
        self.error = error


class IdleAwareChunks:
    """Iterate ``source`` items, interleaving ``IDLE`` on uplink gaps."""

    def __init__(
        self,
        source: Iterable[Any],
        idle_seconds: float,
        *,
        clock: Callable[[], float] = time.monotonic,
        poll_seconds: float | None = None,
    ) -> None:
        if idle_seconds <= 0:
            raise ValueError("idle_seconds must be > 0")
        self._source = source
        self._idle_seconds = idle_seconds
        self._clock = clock
        self._poll_seconds = (
            poll_seconds
            if poll_seconds is not None
            else min(MAX_POLL_SECONDS, idle_seconds / 4)
        )
        self._items: queue.Queue[Any] = queue.Queue()
        self._stop = threading.Event()

    def _pump(self) -> None:
        try:
            for item in self._source:
                if self._stop.is_set():
                    return
                self._items.put(item)
        except BaseException as exc:  # noqa: BLE001 — re-raised on the consumer
            self._items.put(_PumpError(exc))
            return
        self._items.put(_END)

    def __iter__(self) -> Iterator[Any]:
        pump = threading.Thread(
            target=self._pump, name="stt-uplink-pump", daemon=True
        )
        pump.start()
        last_item_at = self._clock()
        gap_reported = False
        try:
            while True:
                try:
                    item = self._items.get(timeout=self._poll_seconds)
                except queue.Empty:
                    if (
                        not gap_reported
                        and self._clock() - last_item_at >= self._idle_seconds
                    ):
                        gap_reported = True
                        yield IDLE
                    continue
                if item is _END:
                    return
                if isinstance(item, _PumpError):
                    raise item.error
                last_item_at = self._clock()
                gap_reported = False
                yield item
        finally:
            # Consumer stopped early: the pump drops whatever still arrives and
            # exits when the request stream ends (the RPC is closing anyway).
            self._stop.set()
