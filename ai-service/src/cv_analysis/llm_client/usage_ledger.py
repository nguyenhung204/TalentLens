"""Per-call LLM cost estimate and per-scope usage ledger (context-local).

Every successful completion is recorded with its model, token usage and
latency. ``llm_usage_scope(tag, session_id=...)`` groups the calls made inside
one unit of work (an RPC, a Kafka message) and logs a single summary line on
exit, so the cost of a feature or of one interview session can be read straight
from the logs:

    LLM usage tag=RouteNextTurn session=... calls=1 prompt_tokens=1830
    completion_tokens=41 cached_tokens=1536 cost_usd=0.000185 latency_ms=812.4

Process-wide totals per model are kept in memory (``usage_totals()``) for ops
endpoints and tests. Prices are USD per 1M tokens and only an ESTIMATE; set
``LLM_PRICES_JSON`` (``{"model": [input, cached_input, output], ...}``) to
override or add models. An unknown model yields ``cost_usd=None``, never a guess.
"""

from __future__ import annotations

import contextlib
import contextvars
import json
import logging
import os
import threading
from dataclasses import dataclass, field
from typing import Iterator, Mapping

logger = logging.getLogger(__name__)

# USD per 1M tokens: (input, cached_input, output). Public OpenAI list prices.
_DEFAULT_PRICES: dict[str, tuple[float, float, float]] = {
    "gpt-4.1": (2.00, 0.50, 8.00),
    "gpt-4.1-mini": (0.40, 0.10, 1.60),
    "gpt-4.1-nano": (0.10, 0.025, 0.40),
    "gpt-4o": (2.50, 1.25, 10.00),
    "gpt-4o-mini": (0.15, 0.075, 0.60),
}

Usage = Mapping[str, "int | None"]


def _load_prices() -> dict[str, tuple[float, float, float]]:
    prices = dict(_DEFAULT_PRICES)
    raw = os.environ.get("LLM_PRICES_JSON", "").strip()
    if not raw:
        return prices
    try:
        data = json.loads(raw)
        for model, triple in data.items():
            inp, cached, out = (float(x) for x in triple)
            prices[str(model)] = (inp, cached, out)
    except (ValueError, TypeError) as exc:
        logger.warning("Ignoring invalid LLM_PRICES_JSON: %s", exc)
    return prices


_PRICES = _load_prices()


def _price_for(model: str) -> tuple[float, float, float] | None:
    """Exact match first, then the longest known prefix (dated snapshots)."""
    if model in _PRICES:
        return _PRICES[model]
    best = max((m for m in _PRICES if model.startswith(m + "-")), key=len, default=None)
    return _PRICES[best] if best else None


def _n(value: int | None) -> int:
    return value if isinstance(value, int) and value > 0 else 0


def estimate_cost_usd(model: str, usage: Usage) -> float | None:
    """Estimated USD cost of one completion (None when the model is unpriced)."""
    price = _price_for(model)
    if price is None:
        return None
    inp, cached_in, out = price
    prompt = _n(usage.get("prompt_tokens"))
    cached = min(_n(usage.get("cached_tokens")), prompt)
    completion = _n(usage.get("completion_tokens"))
    return ((prompt - cached) * inp + cached * cached_in + completion * out) / 1_000_000


@dataclass
class UsageTotals:
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cached_tokens: int = 0
    cost_usd: float = 0.0
    unpriced_calls: int = 0
    latency_ms: float = 0.0

    def add(self, usage: Usage, cost: float | None, latency_ms: float) -> None:
        self.calls += 1
        self.prompt_tokens += _n(usage.get("prompt_tokens"))
        self.completion_tokens += _n(usage.get("completion_tokens"))
        self.cached_tokens += _n(usage.get("cached_tokens"))
        if cost is None:
            self.unpriced_calls += 1
        else:
            self.cost_usd += cost
        self.latency_ms += latency_ms

    def as_dict(self) -> dict[str, float | int]:
        return {
            "calls": self.calls,
            "prompt_tokens": self.prompt_tokens,
            "completion_tokens": self.completion_tokens,
            "cached_tokens": self.cached_tokens,
            "cost_usd": round(self.cost_usd, 6),
            "unpriced_calls": self.unpriced_calls,
            "latency_ms": round(self.latency_ms, 1),
        }


@dataclass
class UsageScope:
    tag: str
    session_id: str | None = None
    totals: UsageTotals = field(default_factory=UsageTotals)
    models: set[str] = field(default_factory=set)


_CURRENT_SCOPE: contextvars.ContextVar[UsageScope | None] = contextvars.ContextVar(
    "llm_usage_scope", default=None
)
_PROCESS_TOTALS: dict[str, UsageTotals] = {}
_LOCK = threading.Lock()


def current_usage_scope() -> UsageScope | None:
    return _CURRENT_SCOPE.get()


def record_llm_usage(model: str, usage: Usage, latency_ms: float) -> float | None:
    """Add one completion to the active scope and the process totals; returns its cost."""
    cost = estimate_cost_usd(model, usage)
    scope = _CURRENT_SCOPE.get()
    if scope is not None:
        scope.totals.add(usage, cost, latency_ms)
        scope.models.add(model)
    with _LOCK:
        _PROCESS_TOTALS.setdefault(model, UsageTotals()).add(usage, cost, latency_ms)
    return cost


@contextlib.contextmanager
def llm_usage_scope(tag: str, *, session_id: str | None = None) -> Iterator[UsageScope]:
    """Group the LLM calls of one unit of work and log one summary line on exit.

    A nested scope keeps its own tag for its summary; its calls also count
    toward the enclosing scope so an outer summary is never short.
    """
    outer = _CURRENT_SCOPE.get()
    scope = UsageScope(tag=tag, session_id=session_id or (outer.session_id if outer else None))
    token = _CURRENT_SCOPE.set(scope)
    try:
        yield scope
    finally:
        _CURRENT_SCOPE.reset(token)
        if outer is not None:
            t = scope.totals
            outer.totals.calls += t.calls
            outer.totals.prompt_tokens += t.prompt_tokens
            outer.totals.completion_tokens += t.completion_tokens
            outer.totals.cached_tokens += t.cached_tokens
            outer.totals.cost_usd += t.cost_usd
            outer.totals.unpriced_calls += t.unpriced_calls
            outer.totals.latency_ms += t.latency_ms
            outer.models |= scope.models
        if scope.totals.calls:
            t = scope.totals
            logger.info(
                "LLM usage tag=%s session=%s calls=%d models=%s prompt_tokens=%d "
                "completion_tokens=%d cached_tokens=%d cost_usd=%.6f unpriced_calls=%d "
                "latency_ms=%.1f",
                scope.tag, scope.session_id or "-", t.calls, ",".join(sorted(scope.models)),
                t.prompt_tokens, t.completion_tokens, t.cached_tokens, t.cost_usd,
                t.unpriced_calls, t.latency_ms,
            )


def usage_totals() -> dict[str, dict[str, float | int]]:
    """Process-wide totals per model since start (or the last reset)."""
    with _LOCK:
        return {model: t.as_dict() for model, t in _PROCESS_TOTALS.items()}


def reset_usage_totals() -> None:
    with _LOCK:
        _PROCESS_TOTALS.clear()
