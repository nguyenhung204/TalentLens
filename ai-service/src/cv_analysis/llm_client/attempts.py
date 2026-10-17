"""Per-attempt budget checks, lane acquisition and budget-bounded sleeps."""

from __future__ import annotations

import threading
import time

from . import budget as _budget
from .budget import current_llm_budget, remaining_llm_budget
from .errors import FailureClassification, GroqLLMClientError
from .lanes import acquire_lane_slot


def attempt_timeout(model: str, client_timeout: float) -> float | None:
    """Per-request timeout for the next attempt under the active budget.

    None when no budget is active or the client timeout is already tighter.
    Raises BUDGET_EXHAUSTED when the caller is gone or too little time is
    left, so the chain stops instead of overrunning the caller's deadline.
    """
    budget = current_llm_budget()
    if budget is None:
        return None
    if budget.cancelled():
        raise GroqLLMClientError(
            f"LLM call abandoned before model={model}: caller is no longer active",
            model=model,
            classification=FailureClassification.BUDGET_EXHAUSTED,
        )
    remaining = budget.remaining()
    if remaining is None:
        return None
    if remaining < _budget.MIN_ATTEMPT_SECONDS:
        raise GroqLLMClientError(
            f"LLM budget exhausted before model={model} "
            f"(remaining={max(remaining, 0.0):.2f}s)",
            model=model,
            classification=FailureClassification.BUDGET_EXHAUSTED,
        )
    return None if remaining >= client_timeout else remaining

def begin_attempt(
    endpoint: str, model: str, client_timeout: float
) -> tuple[threading.BoundedSemaphore, float | None]:
    """Budget pre-check, lane slot, then the timeout left *after* queueing."""
    attempt_timeout(model, client_timeout)
    slot = acquire_lane_slot(endpoint, model, current_llm_budget())
    try:
        return slot, attempt_timeout(model, client_timeout)
    except BaseException:
        slot.release()
        raise

def sleep_within_budget(seconds: float) -> None:
    """Retry backoff that never sleeps past the caller's deadline."""
    remaining = remaining_llm_budget()
    if remaining is not None:
        seconds = min(seconds, remaining - _budget.MIN_ATTEMPT_SECONDS)
    if seconds > 0:
        time.sleep(seconds)
