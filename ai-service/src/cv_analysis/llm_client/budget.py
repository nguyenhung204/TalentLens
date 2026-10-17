"""Caller-scoped deadline, liveness and lane for LLM calls (context-local)."""

from __future__ import annotations

import contextlib
import contextvars
import os
import time
from dataclasses import dataclass
from typing import Callable, Iterator

# Lanes keep unrelated workloads from queueing behind each other:
#   live:  realtime interview turns (greeting / question / RouteNextTurn).
#   eval:  interview scoring (EvaluateAnswer / EvaluateSession / summary).
#   batch: Kafka CV / JD analysis and other HR background generation.
LANE_LIVE = "live"
LANE_EVAL = "eval"
LANE_BATCH = "batch"


def env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    try:
        return float(raw) if raw else default
    except ValueError:
        return default


# Below this remaining budget a new upstream attempt cannot realistically finish.
MIN_ATTEMPT_SECONDS = env_float("LLM_MIN_ATTEMPT_SECONDS", 1.0)

LivenessCheck = Callable[[], bool]


def _is_alive(check: LivenessCheck) -> bool:
    try:
        return bool(check())
    except Exception:  # noqa: BLE001 — a broken probe must not cancel work
        return True


def _combine_liveness(
    outer: LivenessCheck | None,
    inner: LivenessCheck | None,
) -> LivenessCheck | None:
    """Alive only while every supplied probe reports alive."""
    if outer is None or outer is inner:
        return inner
    if inner is None:
        return outer
    return lambda: _is_alive(outer) and _is_alive(inner)


@dataclass(frozen=True)
class LLMCallBudget:
    """Deadline + lane for the LLM calls made inside ``llm_call_budget``."""

    deadline: float | None  # time.monotonic() absolute; None = client default
    lane: str = LANE_BATCH
    is_active: LivenessCheck | None = None

    def remaining(self) -> float | None:
        if self.deadline is None:
            return None
        return self.deadline - time.monotonic()

    def cancelled(self) -> bool:
        if self.is_active is None:
            return False
        return not _is_alive(self.is_active)


_CURRENT_BUDGET: contextvars.ContextVar[LLMCallBudget | None] = contextvars.ContextVar(
    "llm_call_budget", default=None
)


@contextlib.contextmanager
def llm_call_budget(
    seconds: float | None,
    *,
    lane: str | None = None,
    is_active: LivenessCheck | None = None,
) -> Iterator[LLMCallBudget]:
    """Bound every LLM call in this block by one overall deadline.

    The deadline covers the whole model fallback chain, retry sleeps, the
    OpenAI fallback and any follow-up call (e.g. duplicate-question regen).
    ``is_active`` (typically ``grpc.ServicerContext.is_active``) stops further
    upstream attempts once the client has gone away. A nested budget can only
    tighten the outer one: it keeps the outer deadline when that is sooner,
    stays cancelled whenever the outer caller is gone, and inherits the outer
    lane unless one is given. Context-local, so it follows
    ``asyncio.to_thread`` but never leaks across gRPC worker threads.
    """
    outer = _CURRENT_BUDGET.get()
    deadline = time.monotonic() + max(0.0, float(seconds)) if seconds is not None else None
    if outer is not None and outer.deadline is not None:
        deadline = outer.deadline if deadline is None else min(deadline, outer.deadline)
    if lane is None:
        lane = outer.lane if outer is not None else LANE_BATCH
    liveness = _combine_liveness(outer.is_active if outer is not None else None, is_active)
    budget = LLMCallBudget(deadline=deadline, lane=lane, is_active=liveness)
    token = _CURRENT_BUDGET.set(budget)
    try:
        yield budget
    finally:
        _CURRENT_BUDGET.reset(token)


def current_llm_budget() -> LLMCallBudget | None:
    return _CURRENT_BUDGET.get()


def remaining_llm_budget() -> float | None:
    """Seconds left in the active budget (None when unbounded)."""
    budget = _CURRENT_BUDGET.get()
    return budget.remaining() if budget is not None else None
