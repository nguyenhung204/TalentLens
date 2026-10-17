"""Finish steps of handlers whose expensive work already ran.

A handler runs costly work (CV analysis = several LLM calls, OCR) and then a
cheap *finish* step (DB write, publish the result / ``*.failed`` event). If
the finish step hits a transient error the consumer retries the whole record;
without this registry that retry would run the LLM pipeline again.

``complete(event_id, finish)`` remembers ``finish`` until it succeeds;
``resume(event_id)`` at the top of the handler replays only the remembered
finish step. Process-local and bounded: after a restart the pipeline runs
again, which is the pre-existing (correct, only slower) behaviour.
"""

from __future__ import annotations

import logging
import threading
from collections import OrderedDict
from typing import Callable

logger = logging.getLogger(__name__)

# Only records at the head of rewound partitions can be pending; a small cap
# is plenty and bounds memory if records are dead-lettered while pending.
MAX_PENDING_OUTCOMES = 256

FinishStep = Callable[[], None]


class PendingOutcomes:
    """Bounded, thread-safe ``event_id -> finish step`` registry."""

    def __init__(self, max_entries: int = MAX_PENDING_OUTCOMES) -> None:
        self._max_entries = max(1, max_entries)
        self._pending: OrderedDict[str, FinishStep] = OrderedDict()
        self._lock = threading.Lock()

    def complete(self, event_id: str, finish: FinishStep) -> None:
        """Run ``finish``; keep it for :meth:`resume` if it raises (re-raised)."""
        with self._lock:
            self._pending[event_id] = finish
            self._pending.move_to_end(event_id)
            while len(self._pending) > self._max_entries:
                evicted, _ = self._pending.popitem(last=False)
                logger.warning("Dropping pending outcome for event %s (cap reached)", evicted)
        self._run(event_id, finish)

    def resume(self, event_id: str) -> bool:
        """Replay a remembered finish step. True if there was one (and it ran)."""
        with self._lock:
            finish = self._pending.get(event_id)
        if finish is None:
            return False
        logger.info("Resuming finish step for event %s (analysis not re-run)", event_id)
        self._run(event_id, finish)
        return True

    def _run(self, event_id: str, finish: FinishStep) -> None:
        finish()
        with self._lock:
            if self._pending.get(event_id) is finish:
                del self._pending[event_id]

    def clear(self) -> None:
        with self._lock:
            self._pending.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._pending)


# Shared by the CV/JD handlers of this process's AIKafkaConsumer.
PENDING_OUTCOMES = PendingOutcomes()
