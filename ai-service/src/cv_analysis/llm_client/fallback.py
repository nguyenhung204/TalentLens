"""Standby-provider hand-over: when the OpenAI chain is exhausted, ask Claude once.

Rules (spec 11):
  * only for failures that are OpenAI's side of the fence (quota, 429, 5xx/timeout,
    invalid answer, unavailable models, rejected key); never for our own bad request,
    an exhausted budget or a full lane (Claude would fail the same way);
  * a call OpenAI answered never reaches this module (normal cost = 0);
  * the live-interview lane skips the hand-over when under 4s of budget remain;
  * if Claude fails too, the ORIGINAL OpenAI error is raised, so B5 holds: transient
    failures stay transient for Kafka/Temporal retries and ``llm_status`` mapping.
"""

from __future__ import annotations

import logging
from typing import Any

from . import budget as _budget
from .anthropic_chat import AnthropicChatClient
from .budget import LANE_LIVE, current_llm_budget, remaining_llm_budget
from .errors import FailureClassification, LLMClientError
from .settings import fallback_api_key_from_env, load_fallback_settings

logger = logging.getLogger(__name__)

FALLBACK_ELIGIBLE = frozenset(
    {
        FailureClassification.QUOTA_EXHAUSTED,
        FailureClassification.RATE_LIMIT_EXHAUSTED,
        FailureClassification.TRANSIENT_INFRA_ERROR,
        FailureClassification.INVALID_RESPONSE,
        FailureClassification.MODEL_UNAVAILABLE,
        FailureClassification.AUTH_ERROR,
    }
)
LIVE_MIN_FALLBACK_BUDGET_SECONDS = 4.0


def build_fallback_client() -> AnthropicChatClient | None:
    """The standby client from the environment, or None (disabled / no key)."""
    settings = load_fallback_settings()
    if not settings.enabled:
        return None
    return AnthropicChatClient(
        api_key=fallback_api_key_from_env(),
        heavy_model=settings.heavy_model,
        fast_model=settings.fast_model,
        base_url=settings.base_url,
        effort=settings.effort,
    )


def fallback_enabled() -> bool:
    """True when a Claude key is present and the fallback is not switched off."""
    return load_fallback_settings().enabled


def _has_time() -> bool:
    remaining = remaining_llm_budget()
    if remaining is None:
        return True
    active = current_llm_budget()
    if active is not None and active.lane == LANE_LIVE:
        return remaining >= LIVE_MIN_FALLBACK_BUDGET_SECONDS
    return remaining >= _budget.MIN_ATTEMPT_SECONDS


def run_fallback_json(
    fallback: AnthropicChatClient,
    primary_error: LLMClientError,
    *,
    system_prompt: str,
    user_prompt: str,
    temperature: float,
    max_tokens: int,
    use_fast_model: bool,
) -> dict[str, Any]:
    """Return Claude's JSON, or raise ``primary_error`` when not eligible / Claude fails."""
    if primary_error.classification not in FALLBACK_ELIGIBLE:
        raise primary_error
    if not _has_time():
        logger.info("Fallback skipped: not enough time budget left")
        raise primary_error
    label = primary_error.classification.value if primary_error.classification else "unknown"
    model = fallback.fast_model if use_fast_model else fallback.heavy_model
    logger.warning(
        "OpenAI chain exhausted (classification=%s); trying fallback provider=anthropic model=%s",
        label, model,
    )
    try:
        return fallback.generate_json(
            system_prompt, user_prompt, temperature=temperature, model=model, max_tokens=max_tokens
        )
    except LLMClientError as fb_exc:
        fb_label = fb_exc.classification.value if fb_exc.classification else "unknown"
        logger.error("Fallback provider=anthropic failed (classification=%s); raising OpenAI error", fb_label)
        raise primary_error  # noqa: B904 - keep OpenAI's own cause chain
