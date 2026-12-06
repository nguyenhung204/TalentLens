"""Process-wide fair-share budget for realtime partial decodes.

Every live stream asks for partials on its own cadence. With many concurrent
speakers the shared whisper.cpp contexts cannot keep up, so the budget spreads
a fixed global partial rate (``STT_PARTIAL_RATE`` decodes/second) evenly over
the streams that are currently speaking:

    effective_interval = max(configured_interval, active_speakers / rate)

Finals never consult the budget — they always run. ``STT_PARTIAL_RATE`` unset
or ``<= 0`` disables the budget (behaviour identical to before).

``STT_PARTIAL_AUDIO_CTX`` (default 0 = off) shrinks the whisper encoder audio
context for partials only; see :func:`partial_audio_ctx`.
"""

from __future__ import annotations

import itertools
import logging
import os
import threading
import time
from typing import Callable

logger = logging.getLogger(__name__)

# A stream counts as an active speaker while it requested a partial recently.
ACTIVE_SPEAKER_WINDOW_SECONDS = 3.0
_STATS_LOG_INTERVAL_SECONDS = 30.0

_STREAM_IDS = itertools.count(1)


def next_stream_key() -> int:
    """Unique key per stream engine copy (registry identity)."""
    return next(_STREAM_IDS)


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        logger.warning("Invalid %s=%r; using %s", name, raw, default)
        return default


def partial_audio_ctx() -> int:
    """``STT_PARTIAL_AUDIO_CTX``: encoder frames for partials (0 = full 1500).

    1500 frames = 30 s; 384 ≈ 7.7 s which still covers the 6 s partial window
    and makes the encoder ~4x cheaper. Finals always use the full context.
    """
    raw = os.environ.get("STT_PARTIAL_AUDIO_CTX", "").strip()
    if not raw:
        return 0
    try:
        return max(0, min(1500, int(raw)))
    except ValueError:
        logger.warning("Invalid STT_PARTIAL_AUDIO_CTX=%r; disabled", raw)
        return 0


def partial_window_cap_seconds() -> float:
    """Longest audio a partial may decode given ``STT_PARTIAL_AUDIO_CTX``.

    One encoder frame is 20 ms; 0.5 s is left as headroom so the context never
    cuts into the audio. ``inf`` when the context is not shrunk (0 = full 30 s).
    """
    ctx = partial_audio_ctx()
    return ctx * 0.02 - 0.5 if ctx > 0 else float("inf")


class PartialBudget:
    """Active-speaker registry + per-stream fair-share partial interval."""

    def __init__(
        self,
        rate_per_second: float = 0.0,
        *,
        active_window_seconds: float = ACTIVE_SPEAKER_WINDOW_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.rate_per_second = float(rate_per_second)
        self._window = float(active_window_seconds)
        self._clock = clock
        self._lock = threading.Lock()
        self._last_seen: dict[int, float] = {}
        self._last_partial: dict[int, float] = {}
        self._granted = 0
        self._deferred = 0
        self._last_stats_log = clock()

    @property
    def enabled(self) -> bool:
        return self.rate_per_second > 0

    def _prune(self, now: float) -> None:
        stale = [k for k, seen in self._last_seen.items() if now - seen > self._window]
        for key in stale:
            self._last_seen.pop(key, None)
            self._last_partial.pop(key, None)

    def active_speakers(self) -> int:
        with self._lock:
            self._prune(self._clock())
            return len(self._last_seen)

    def effective_interval(self, configured_interval: float) -> float:
        """Interval each speaker gets right now (never below the configured one)."""
        if not self.enabled:
            return configured_interval
        with self._lock:
            self._prune(self._clock())
            speakers = max(1, len(self._last_seen))
        return max(configured_interval, speakers / self.rate_per_second)

    def note_speaking(self, stream_key: int) -> None:
        """Refresh ``stream_key`` as an active speaker (every speech chunk).

        Called independently of ``allow`` so a speaker whose fair-share
        interval exceeds the activity window is not pruned between partials.
        """
        if not self.enabled:
            return
        with self._lock:
            self._last_seen[stream_key] = self._clock()

    def allow(self, stream_key: int, configured_interval: float) -> bool:
        """Mark ``stream_key`` as speaking; True if its partial may run now.

        A denied partial leaves the caller's audio counters untouched, so the
        next chunk simply asks again.
        """
        if not self.enabled:
            return True
        now = self._clock()
        with self._lock:
            self._last_seen[stream_key] = now
            self._prune(now)
            speakers = max(1, len(self._last_seen))
            interval = max(configured_interval, speakers / self.rate_per_second)
            last = self._last_partial.get(stream_key)
            allowed = last is None or (now - last) >= interval
            if allowed:
                self._last_partial[stream_key] = now
                self._granted += 1
            else:
                self._deferred += 1
            self._maybe_log_stats(now, speakers, interval)
        return allowed

    def release(self, stream_key: int) -> None:
        """Stream finished or reset: stop counting it as a speaker."""
        with self._lock:
            self._last_seen.pop(stream_key, None)
            self._last_partial.pop(stream_key, None)

    def _maybe_log_stats(self, now: float, speakers: int, interval: float) -> None:
        if now - self._last_stats_log < _STATS_LOG_INTERVAL_SECONDS:
            return
        self._last_stats_log = now
        logger.info(
            "STT partial budget: speakers=%d rate=%.1f/s interval=%.2fs "
            "granted=%d deferred=%d",
            speakers,
            self.rate_per_second,
            interval,
            self._granted,
            self._deferred,
        )
        self._granted = 0
        self._deferred = 0


_BUDGET: PartialBudget | None = None
_BUDGET_LOCK = threading.Lock()


def get_partial_budget() -> PartialBudget:
    """Process-wide budget configured once from ``STT_PARTIAL_RATE``."""
    global _BUDGET
    with _BUDGET_LOCK:
        if _BUDGET is None:
            rate = _env_float("STT_PARTIAL_RATE", 0.0)
            _BUDGET = PartialBudget(rate)
            if _BUDGET.enabled:
                logger.info("STT partial budget enabled: %.1f partials/s", rate)
        return _BUDGET


def reset_partial_budget_for_tests(budget: PartialBudget | None = None) -> None:
    global _BUDGET
    with _BUDGET_LOCK:
        _BUDGET = budget
