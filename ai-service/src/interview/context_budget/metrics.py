"""Duplicate-accepted metrics / auto-rollback (in-process) and prompt-size buckets."""

from __future__ import annotations

import logging
import os
import time
from collections import deque

logger = logging.getLogger("interview.context_budget")


DUPLICATE_ACCEPTED_ALERT_RATIO = 0.15
DUPLICATE_ALERT_WINDOW_SEC = 3600
DUPLICATE_AUTO_ROLLBACK_SEC = 7200


# --- Duplicate-accepted metrics / auto-rollback (in-process) ---

_accepted_events: deque[float] = deque()
_main_q_events: deque[float] = deque()
_above_threshold_since: float | None = None
_guard_auto_disabled: bool = False


def duplicate_question_guard_enabled() -> bool:
    global _guard_auto_disabled
    if _guard_auto_disabled:
        return False
    raw = (os.getenv("DUPLICATE_QUESTION_GUARD_ENABLED", "true") or "").strip().lower()
    return raw not in ("0", "false", "off", "no")


def record_main_question(*, accepted_duplicate: bool = False) -> None:
    """Record a main-question emit for rolling alert metrics.

    Auto-rollback only flips a process flag when env
    DUPLICATE_GUARD_AUTO_ROLLBACK=true (default false) to avoid silencing
    the guard for all sessions after one noisy cohort.
    """
    global _above_threshold_since, _guard_auto_disabled
    now = time.monotonic()
    cutoff = now - DUPLICATE_ALERT_WINDOW_SEC
    _main_q_events.append(now)
    if accepted_duplicate:
        _accepted_events.append(now)
        logger.warning("interview.duplicate_question_accepted")
    while _main_q_events and _main_q_events[0] < cutoff:
        _main_q_events.popleft()
    while _accepted_events and _accepted_events[0] < cutoff:
        _accepted_events.popleft()

    total = len(_main_q_events)
    if total == 0:
        return
    ratio = len(_accepted_events) / total
    if ratio > DUPLICATE_ACCEPTED_ALERT_RATIO:
        if _above_threshold_since is None:
            _above_threshold_since = now
            logger.warning(
                "interview.duplicate_accepted_alert ratio=%.3f threshold=%.2f",
                ratio,
                DUPLICATE_ACCEPTED_ALERT_RATIO,
            )
        elif now - _above_threshold_since >= DUPLICATE_AUTO_ROLLBACK_SEC:
            allow = (
                os.getenv("DUPLICATE_GUARD_AUTO_ROLLBACK", "false") or ""
            ).strip().lower() in ("1", "true", "yes", "on")
            if allow and not _guard_auto_disabled:
                _guard_auto_disabled = True
                logger.error(
                    "interview.duplicate_guard_auto_disabled ratio=%.3f duration_s=%.0f",
                    ratio,
                    now - _above_threshold_since,
                )
    else:
        _above_threshold_since = None


def reset_duplicate_metrics_for_tests() -> None:
    """Test helper."""
    global _above_threshold_since, _guard_auto_disabled
    _accepted_events.clear()
    _main_q_events.clear()
    _above_threshold_since = None
    _guard_auto_disabled = False


def estimate_prompt_tokens(*parts: str) -> int:
    """Rough token estimate (~4 chars/token) for bucket metrics."""
    return sum(max(1, len(p) // 4) for p in parts if p)


def turn_count_bucket(n_turns: int) -> str:
    if n_turns <= 5:
        return "short"
    if n_turns <= 12:
        return "mid"
    return "long"
