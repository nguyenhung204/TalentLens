"""Bounded concurrency lanes, one set per provider endpoint.

Each (provider endpoint, lane) pair owns its own semaphore, so:
  * live interview turns never queue behind scoring or CV/JD batch jobs;
  * interview scoring never queues behind a burst of CV analyzers;
  * an OpenAI-backed interview client never consumes Groq slots (and the
    other way round), because the endpoint is part of the key.
Acquires are bounded: a saturated lane fails fast with LANE_SATURATED
(callers already have deterministic fallbacks / Temporal retries) instead
of blocking a gRPC worker forever.
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from urllib.parse import urlparse

from . import budget as _budget
from .budget import LANE_BATCH, LANE_EVAL, LANE_LIVE, LLMCallBudget, env_float
from .errors import FailureClassification, GroqLLMClientError

DEFAULT_LIVE_MAX_CONCURRENT = 8
DEFAULT_EVAL_MAX_CONCURRENT = 4
DEFAULT_BATCH_MAX_CONCURRENT = 2
DEFAULT_LIVE_ACQUIRE_TIMEOUT = 3.0
DEFAULT_EVAL_ACQUIRE_TIMEOUT = 120.0
DEFAULT_BATCH_ACQUIRE_TIMEOUT = 300.0


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    try:
        value = int(raw) if raw else default
    except ValueError:
        return default
    return value if value > 0 else default


@dataclass(frozen=True)
class LaneSpec:
    max_concurrent: int
    acquire_timeout: float


def lane_specs_from_env() -> dict[str, LaneSpec]:
    # GROQ_* names are kept for existing deployments; they size every
    # provider's lane of that kind, not only Groq's.
    return {
        LANE_LIVE: LaneSpec(
            _env_int("GROQ_LIVE_MAX_CONCURRENT_CALLS", DEFAULT_LIVE_MAX_CONCURRENT),
            env_float("GROQ_LIVE_ACQUIRE_TIMEOUT_SECONDS", DEFAULT_LIVE_ACQUIRE_TIMEOUT),
        ),
        LANE_EVAL: LaneSpec(
            _env_int("LLM_EVAL_MAX_CONCURRENT_CALLS", DEFAULT_EVAL_MAX_CONCURRENT),
            env_float("LLM_EVAL_ACQUIRE_TIMEOUT_SECONDS", DEFAULT_EVAL_ACQUIRE_TIMEOUT),
        ),
        LANE_BATCH: LaneSpec(
            _env_int("GROQ_MAX_CONCURRENT_CALLS", DEFAULT_BATCH_MAX_CONCURRENT),
            env_float("GROQ_BATCH_ACQUIRE_TIMEOUT_SECONDS", DEFAULT_BATCH_ACQUIRE_TIMEOUT),
        ),
    }


def provider_endpoint_key(base_url: str) -> str:
    """Stable identity of a provider endpoint (scheme + host + path)."""
    parsed = urlparse((base_url or "").strip().rstrip("/"))
    if not parsed.netloc:
        return (base_url or "").strip().rstrip("/").lower()
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}{parsed.path}"


class LaneRegistry:
    """Lazily created ``(endpoint, lane) -> BoundedSemaphore`` map."""

    def __init__(self, specs: dict[str, LaneSpec] | None = None) -> None:
        self._specs = dict(specs) if specs is not None else lane_specs_from_env()
        self._lock = threading.Lock()
        self._semaphores: dict[tuple[str, str], threading.BoundedSemaphore] = {}

    def spec(self, lane: str) -> LaneSpec:
        return self._specs.get(lane) or self._specs[LANE_BATCH]

    def semaphore(self, endpoint: str, lane: str) -> threading.BoundedSemaphore:
        lane = lane if lane in self._specs else LANE_BATCH
        key = (endpoint, lane)
        with self._lock:
            semaphore = self._semaphores.get(key)
            if semaphore is None:
                semaphore = threading.BoundedSemaphore(self._specs[lane].max_concurrent)
                self._semaphores[key] = semaphore
            return semaphore

    def configure(self, specs: dict[str, LaneSpec]) -> None:
        """Replace lane sizes and drop existing semaphores (tests / reload)."""
        with self._lock:
            self._specs = dict(specs)
            self._semaphores.clear()


lane_registry = LaneRegistry()


def acquire_lane_slot(
    endpoint: str,
    model: str,
    budget: LLMCallBudget | None,
    registry: LaneRegistry | None = None,
) -> threading.BoundedSemaphore:
    """Acquire a slot for the budget's lane on ``endpoint``; fail fast when full."""
    registry = registry or lane_registry
    lane = budget.lane if budget is not None else LANE_BATCH
    semaphore = registry.semaphore(endpoint, lane)
    wait = registry.spec(lane).acquire_timeout
    remaining = budget.remaining() if budget is not None else None
    if remaining is not None:
        wait = max(0.0, min(wait, remaining - _budget.MIN_ATTEMPT_SECONDS))
    if not semaphore.acquire(timeout=wait):
        raise GroqLLMClientError(
            f"LLM {lane} lane saturated (waited {wait:.1f}s) for model={model}",
            model=model,
            classification=FailureClassification.LANE_SATURATED,
        )
    return semaphore
