"""GroqLLMClient - Groq Cloud API client for CV analysis LLM inference.

Uses Groq's chat completions endpoint with JSON mode for fast,
structured output generation. Supports model fallback chain for
rate limit resilience and cost optimization.

When Groq is exhausted (rate limit / TPM / unavailable), falls back to
OpenAI ChatGPT using the same OPENAI_API_KEY / INTERVIEW_LLM_* config as
live interview — without shrinking prompts.
"""

from __future__ import annotations

import contextlib
import contextvars
from dataclasses import dataclass
from enum import Enum
import json
import logging
import os
import random
import threading
import time
from typing import Any, Callable, Iterator

import httpx

logger = logging.getLogger(__name__)


class FailureClassification(str, Enum):
    """Semantic failure classification for LLM provider errors."""

    RATE_LIMIT_EXHAUSTED = "rate_limit_exhausted"  # 429, 413, code=rate_limit_exceeded
    MODEL_UNAVAILABLE = "model_unavailable"        # 404, code=model_not_found
    AUTH_ERROR = "auth_error"                      # 401, 403, code=invalid_api_key
    TRANSIENT_INFRA_ERROR = "transient_infra_error"# 5xx, timeout, connect/network
    CLIENT_ERROR = "client_error"                  # 400 (except json_validate), 422
    INVALID_RESPONSE = "invalid_response"          # JSON parse failed, empty tool call
    CHAIN_EXHAUSTED = "chain_exhausted"            # All models in chain exhausted
    BUDGET_EXHAUSTED = "budget_exhausted"          # Caller deadline spent / client gone
    LANE_SATURATED = "lane_saturated"              # Concurrency lane full past acquire timeout


class GroqLLMClientError(Exception):
    """Raised when GroqLLMClient encounters an unrecoverable error."""

    def __init__(
        self,
        message: str,
        model: str = "",
        status_code: int | None = None,
        classification: FailureClassification | None = None,
    ) -> None:
        super().__init__(message)
        self.model = model
        self.status_code = status_code
        self.classification = classification


class ModelHealthRegistry:
    """Thread-safe registry tracking model availability, cooldowns, and backoff.

    Ensures that models returning 404/model_not_found are permanently excluded
    from active fallback chains across subsequent requests, and models returning
    429/TPM errors enter controlled cooldown with exponential backoff and jitter.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._unavailable_models: set[str] = set()
        self._model_cooldowns: dict[str, float] = {}  # model -> monotonic timestamp
        self._consecutive_429s: dict[str, int] = {}    # model -> consecutive 429 count

    def mark_unavailable(self, model: str, reason: str = "model_not_found") -> None:
        """Permanently mark a model as unavailable for the lifetime of the process."""
        with self._lock:
            self._unavailable_models.add(model)
            logger.warning(
                "[ModelHealthRegistry] Model '%s' marked permanently unavailable (%s). "
                "Excluded from active fallback chain.",
                model,
                reason,
            )

    def is_available(self, model: str) -> bool:
        """Check if model is available (not marked permanently unavailable)."""
        with self._lock:
            return model not in self._unavailable_models

    def record_429(self, model: str, retry_after: float | None = None) -> float:
        """Record a 429 rate limit error for model and calculate cooldown duration.

        Returns:
            The calculated cooldown duration in seconds.
        """
        with self._lock:
            count = self._consecutive_429s.get(model, 0) + 1
            self._consecutive_429s[model] = count

            if retry_after is not None and retry_after > 0:
                cooldown = min(retry_after, 60.0)
            else:
                base = 5.0
                backoff = min(60.0, base * (2 ** min(count - 1, 4)))
                jitter = random.uniform(0.5, 2.0)
                cooldown = min(60.0, backoff + jitter)

            self._model_cooldowns[model] = time.monotonic() + cooldown
            logger.warning(
                "[ModelHealthRegistry] Model '%s' entered cooldown for %.1fs "
                "(consecutive_429s=%d, retry_after=%s)",
                model,
                cooldown,
                count,
                retry_after,
            )
            return cooldown

    def is_in_cooldown(self, model: str) -> tuple[bool, float]:
        """Check if model is currently cooling down.

        Returns:
            (is_cooling_down, remaining_seconds)
        """
        with self._lock:
            cooldown_until = self._model_cooldowns.get(model, 0.0)
            remaining = cooldown_until - time.monotonic()
            if remaining > 0:
                return True, remaining
            if model in self._consecutive_429s and cooldown_until > 0:
                self._consecutive_429s[model] = 0
            return False, 0.0

    def record_success(self, model: str) -> None:
        """Reset consecutive 429 count on successful response."""
        with self._lock:
            self._consecutive_429s[model] = 0
            self._model_cooldowns.pop(model, None)

    def filter_active_chain(self, models: list[str]) -> list[str]:
        """Filter out models that are permanently marked unavailable."""
        with self._lock:
            return [m for m in models if m not in self._unavailable_models]

    def reset(self) -> None:
        """Reset all health tracking state (primarily for tests)."""
        with self._lock:
            self._unavailable_models.clear()
            self._model_cooldowns.clear()
            self._consecutive_429s.clear()


model_health_registry = ModelHealthRegistry()


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    try:
        return float(raw) if raw else default
    except ValueError:
        return default


# Two independent concurrency lanes so Kafka CV/JD batch jobs can never queue
# live interview turns (RouteNextTurn / GenerateQuestion) behind them.
#   batch: CV analysis, JD analysis, evaluation/summary — protects Groq TPM.
#   live:  realtime interview calls — sized for concurrent sessions.
# Acquires are bounded: a saturated lane fails fast with a GroqLLMClientError
# (callers already have deterministic fallbacks) instead of blocking forever.
_GROQ_MAX_CONCURRENT = int(os.environ.get("GROQ_MAX_CONCURRENT_CALLS", "3"))
_GROQ_SEMAPHORE = threading.Semaphore(_GROQ_MAX_CONCURRENT)  # batch lane
_GROQ_LIVE_MAX_CONCURRENT = int(os.environ.get("GROQ_LIVE_MAX_CONCURRENT_CALLS", "8"))
_GROQ_LIVE_SEMAPHORE = threading.Semaphore(_GROQ_LIVE_MAX_CONCURRENT)
_BATCH_ACQUIRE_TIMEOUT = _env_float("GROQ_BATCH_ACQUIRE_TIMEOUT_SECONDS", 300.0)
_LIVE_ACQUIRE_TIMEOUT = _env_float("GROQ_LIVE_ACQUIRE_TIMEOUT_SECONDS", 3.0)
# Below this remaining budget a new upstream attempt cannot realistically finish.
MIN_ATTEMPT_SECONDS = _env_float("LLM_MIN_ATTEMPT_SECONDS", 1.0)

LANE_LIVE = "live"
LANE_BATCH = "batch"


@dataclass(frozen=True)
class LLMCallBudget:
    """Deadline + lane for the LLM calls made inside ``llm_call_budget``."""

    deadline: float | None  # time.monotonic() absolute; None = client default
    lane: str = LANE_BATCH
    is_active: Callable[[], bool] | None = None

    def remaining(self) -> float | None:
        if self.deadline is None:
            return None
        return self.deadline - time.monotonic()

    def cancelled(self) -> bool:
        if self.is_active is None:
            return False
        try:
            return not bool(self.is_active())
        except Exception:  # noqa: BLE001
            return False


_CURRENT_BUDGET: contextvars.ContextVar[LLMCallBudget | None] = contextvars.ContextVar(
    "llm_call_budget", default=None
)


@contextlib.contextmanager
def llm_call_budget(
    seconds: float | None,
    *,
    lane: str = LANE_BATCH,
    is_active: Callable[[], bool] | None = None,
) -> Iterator[LLMCallBudget]:
    """Bound every LLM call in this block by one overall deadline.

    The deadline covers the whole model fallback chain, retry sleeps, the
    OpenAI fallback and any follow-up call (e.g. duplicate-question regen).
    ``is_active`` (typically ``grpc.ServicerContext.is_active``) stops further
    upstream attempts once the client has gone away. A nested budget can only
    tighten the outer deadline, never extend it. Context-local, so it follows
    ``asyncio.to_thread`` but never leaks across gRPC worker threads.
    """
    outer = _CURRENT_BUDGET.get()
    deadline = time.monotonic() + max(0.0, float(seconds)) if seconds is not None else None
    if outer is not None and outer.deadline is not None:
        deadline = outer.deadline if deadline is None else min(deadline, outer.deadline)
    budget = LLMCallBudget(deadline=deadline, lane=lane, is_active=is_active)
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


class GroqLLMClient:
    """Groq Cloud API client for CV analysis LLM inference.

    Uses Groq's chat completions endpoint with JSON mode for fast,
    structured output generation. Supports model fallback chain for
    rate limit resilience and cost optimization.
    """

    # Groq production model fallback chain (ordered by preference).
    # Updated 2026-08: llama-3.1-8b-instant, llama-3.3-70b-versatile, and
    # qwen/qwen3-32b were deprecated by Groq on 2026-06-17.
    # Live replacements: openai/gpt-oss-120b (primary), openai/gpt-oss-20b
    # (fast/cheap), qwen/qwen3.6-27b (preview alternative).
    FREE_MODELS = [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "qwen/qwen3.6-27b",
    ]

    # Retry next Groq model (and eventually OpenAI) on these statuses.
    # 413: Groq TPM "Payload Too Large" / rate_limit_exceeded
    _FALLBACK_STATUS_CODES = frozenset({404, 413, 429})
    _FALLBACK_ERROR_CODES = frozenset({
        "json_validate_failed",
        "model_not_found",
        "rate_limit_exceeded",
    })

    def __init__(
        self,
        api_key: str | None = None,
        model: str = "openai/gpt-oss-120b",
        base_url: str = "https://api.groq.com/openai/v1",
        timeout: float = 120.0,
        fallback_models: list[str] | None = None,
        use_json_response_format: bool = True,
        openai_api_key: str | None = None,
        openai_base_url: str | None = None,
        openai_model: str | None = None,
        health_registry: ModelHealthRegistry | None = None,
    ) -> None:
        """Initialize the Groq LLM client.

        Args:
            api_key: Groq API key. Falls back to GROQ_API_KEY env var if not provided.
            model: Primary model to use for inference.
            base_url: Base URL for the Groq API.
            timeout: Request timeout in seconds.
            fallback_models: Ordered list of fallback models for rate limit resilience.
                Defaults to FREE_MODELS if not provided. Pass [] to disable fallbacks.
            use_json_response_format: When True, request OpenAI json_object mode.
                Disable for OpenAI-compatible proxies that reject response_format.
            openai_api_key: Optional OpenAI key for provider fallback after Groq fails.
                Defaults to OPENAI_API_KEY / INTERVIEW_LLM_API_KEY.
            openai_base_url: OpenAI-compatible base URL (default api.openai.com/v1).
            openai_model: ChatGPT model for fallback (default INTERVIEW_LLM_MODEL / gpt-4o-mini).
            health_registry: ModelHealthRegistry instance (defaults to shared singleton).
        """
        self._api_key = api_key or os.environ.get("GROQ_API_KEY", "")
        self._model = model
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._fallback_models = (
            list(fallback_models) if fallback_models is not None else list(self.FREE_MODELS)
        )
        self._use_json_response_format = use_json_response_format
        self._health_registry = health_registry or model_health_registry

        openai_key = (
            openai_api_key
            if openai_api_key is not None
            else (
                os.environ.get("OPENAI_API_KEY", "").strip()
                or os.environ.get("INTERVIEW_LLM_API_KEY", "").strip()
            )
        )
        self._openai_api_key = openai_key if openai_key.startswith("sk-") else ""
        self._openai_base_url = (
            openai_base_url
            or os.environ.get("INTERVIEW_LLM_BASE_URL", "").strip()
            or "https://api.openai.com/v1"
        ).rstrip("/")
        self._openai_model = (
            openai_model
            or os.environ.get("CV_ANALYSIS_OPENAI_MODEL", "").strip()
            or os.environ.get("INTERVIEW_LLM_MODEL", "").strip()
            or "gpt-4o-mini"
        )

        headers = {
            "Content-Type": "application/json",
        }

        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        else:
            logger.warning(
                "GroqLLMClient initialized without API key. Set GROQ_API_KEY environment "
                "variable or pass api_key parameter. API calls will fail with 401 Unauthorized."
            )

        self._client = httpx.Client(
            timeout=httpx.Timeout(self._timeout, connect=10.0),
            headers=headers,
        )

        logger.info(
            f"GroqLLMClient initialized: model={self._model}, "
            f"base_url={self._base_url}, "
            f"fallback_chain_size={len(self._fallback_models)}, "
            f"json_response_format={self._use_json_response_format}, "
            f"has_api_key={bool(self._api_key)}, "
            f"openai_fallback={bool(self._openai_api_key)} "
            f"(model={self._openai_model if self._openai_api_key else 'n/a'})"
        )

    @classmethod
    def reset_health_registry(cls) -> None:
        """Reset the shared model health registry state."""
        model_health_registry.reset()

    def is_model_available(self, model: str) -> bool:
        """Check if a model is currently marked available in the health registry."""
        return self._health_registry.is_available(model)

    def mark_model_unavailable(self, model: str, reason: str = "manual") -> None:
        """Explicitly mark a model as unavailable."""
        self._health_registry.mark_unavailable(model, reason)

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        """Generate a JSON response using Groq, then OpenAI on capacity failures.

        Tries active Groq models in sequence. Respects failure semantics:
        - 429/413: Controlled cooldown/backoff, respecting Retry-After.
        - 404/model_not_found: Model permanently excluded from active chain.
        - 401/403: Authentication failure; skips remaining Groq models.
        - 5xx/network: Transient infrastructure failure; retries next model.
        - Groq chain exhausted: Fallback to OpenAI with structured observability.
        """
        models_to_try = self._build_model_chain(primary_override=model)

        if not models_to_try:
            logger.warning(
                "All configured Groq models are marked unavailable (%s); fast-falling back to OpenAI model=%s",
                self._fallback_models,
                self._openai_model,
            )
            if self._openai_api_key:
                return self._invoke_openai_fallback(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    last_status=404,
                    last_classification=FailureClassification.MODEL_UNAVAILABLE,
                    fallback_reason="All configured Groq models marked unavailable",
                )
            raise GroqLLMClientError(
                "All Groq models marked unavailable and OpenAI fallback not configured",
                status_code=404,
                classification=FailureClassification.MODEL_UNAVAILABLE,
            )

        # Check for active cooldowns among candidates
        active_candidates: list[str] = []
        cooldown_candidates: list[tuple[str, float]] = []
        for m in models_to_try:
            cooling, remaining = self._health_registry.is_in_cooldown(m)
            if cooling:
                cooldown_candidates.append((m, remaining))
            else:
                active_candidates.append(m)

        # Fast fallback if ALL models are currently cooling down
        if not active_candidates and cooldown_candidates and self._openai_api_key:
            cooldown_summary = ", ".join(f"{m} ({rem:.1f}s rem)" for m, rem in cooldown_candidates)
            logger.warning(
                "All Groq models in active cooldown: %s; fast-falling back to OpenAI model=%s",
                cooldown_summary,
                self._openai_model,
            )
            return self._invoke_openai_fallback(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
                last_status=429,
                last_classification=FailureClassification.RATE_LIMIT_EXHAUSTED,
                fallback_reason=f"All Groq models in cooldown: {cooldown_summary}",
            )

        ordered_models = active_candidates + [m for m, _ in cooldown_candidates]

        last_status: int | None = None
        last_classification: FailureClassification | None = None
        last_error: Exception | None = None
        groq_exhausted_retryable = False

        total_models = len(ordered_models)
        for idx, use_model in enumerate(ordered_models):
            cooling, remaining = self._health_registry.is_in_cooldown(use_model)
            if cooling and idx < total_models - 1:
                logger.info(
                    "Skipping model=%s in cooldown (%.1fs remaining), trying next",
                    use_model,
                    remaining,
                )
                continue

            lane_slot, attempt_timeout = self._begin_attempt(use_model)
            start_time = time.monotonic()
            try:
                result = self._call_chat_completions(
                    model=use_model,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    timeout=attempt_timeout,
                )
                elapsed_ms = (time.monotonic() - start_time) * 1000
                self._health_registry.record_success(use_model)
                logger.info(
                    "LLM call succeeded: provider=groq, model=%s, latency_ms=%.1f",
                    use_model,
                    elapsed_ms,
                )
                return result

            except httpx.HTTPStatusError as e:
                status = e.response.status_code
                last_status = status
                last_error = e
                classification = self._classify_error(e, status, e.response)
                last_classification = classification

                if classification == FailureClassification.RATE_LIMIT_EXHAUSTED:
                    retry_after_raw = e.response.headers.get("retry-after", "")
                    try:
                        wait = float(retry_after_raw) if retry_after_raw else None
                    except (ValueError, TypeError):
                        wait = None
                    cooldown = self._health_registry.record_429(use_model, wait)
                    # Note: Cooldown is tracked in registry; sleep not needed as
                    # subsequent models will respect is_in_cooldown check
                    logger.warning(
                        "Rate limit exhausted (HTTP %s) on model=%s. Cooldown set to %.1fs. "
                        "Trying next model (%d/%d): %s",
                        status,
                        use_model,
                        cooldown,
                        idx + 1,
                        total_models,
                        e.response.text[:200],
                    )
                    groq_exhausted_retryable = True
                    continue

                if classification == FailureClassification.MODEL_UNAVAILABLE:
                    self._health_registry.mark_unavailable(use_model, reason=f"HTTP {status} model_not_found")
                    logger.warning(
                        "Model '%s' returned 404 model_not_found. Marked unavailable and removed from active chain. "
                        "Trying next model (%d/%d): %s",
                        use_model,
                        idx + 1,
                        total_models,
                        e.response.text[:200],
                    )
                    groq_exhausted_retryable = True
                    continue

                if classification == FailureClassification.AUTH_ERROR:
                    logger.error(
                        "Groq authentication failure (HTTP %s) on model=%s. "
                        "Aborting Groq chain (credentials invalid for all Groq models).",
                        status,
                        use_model,
                    )
                    groq_exhausted_retryable = True
                    break

                if classification == FailureClassification.TRANSIENT_INFRA_ERROR:
                    logger.warning(
                        "Transient provider error (HTTP %s) on model=%s. Trying next model (%d/%d): %s",
                        status,
                        use_model,
                        idx + 1,
                        total_models,
                        e.response.text[:200],
                    )
                    groq_exhausted_retryable = True
                    continue

                if classification == FailureClassification.INVALID_RESPONSE:
                    logger.warning(
                        "Invalid response from model=%s (HTTP %s). Trying next model (%d/%d): %s",
                        use_model,
                        status,
                        idx + 1,
                        total_models,
                        e.response.text[:200],
                    )
                    groq_exhausted_retryable = True
                    continue

                # CLIENT_ERROR (400, 422, etc.) is non-retryable across models
                logger.error(
                    "Non-retryable client error (HTTP %s) on model=%s: %s",
                    status,
                    use_model,
                    e.response.text[:200],
                )
                raise GroqLLMClientError(
                    f"Groq API error: {status} - {e.response.text}",
                    model=use_model,
                    status_code=status,
                    classification=classification,
                ) from e

            except (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError) as e:
                last_error = e
                last_classification = FailureClassification.TRANSIENT_INFRA_ERROR
                groq_exhausted_retryable = True
                logger.warning(
                    "Network/transport error on model=%s: %s. Trying next model (%d/%d)",
                    use_model,
                    e,
                    idx + 1,
                    total_models,
                )
                continue

            except GroqLLMClientError as e:
                last_error = e
                last_classification = FailureClassification.INVALID_RESPONSE
                if "Failed to parse JSON" in str(e):
                    logger.warning(
                        "Invalid JSON from model=%s, trying next (%d/%d)",
                        use_model,
                        idx + 1,
                        total_models,
                    )
                    groq_exhausted_retryable = True
                    continue
                raise
            finally:
                lane_slot.release()

        if groq_exhausted_retryable and self._openai_api_key:
            fallback_reason = (
                f"Groq chain exhausted (last_status={last_status}, "
                f"classification={last_classification.value if last_classification else 'unknown'})"
            )
            return self._invoke_openai_fallback(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
                last_status=last_status,
                last_classification=last_classification,
                fallback_reason=fallback_reason,
            )

        last_model = ordered_models[-1] if ordered_models else (model or self._model)
        if isinstance(last_error, httpx.TimeoutException):
            err_msg = f"Groq API timeout after {self._timeout}s on model={last_model}: {last_error}"
        elif isinstance(last_error, httpx.ConnectError):
            err_msg = f"Groq API connection failed for model={last_model}: {last_error}"
        elif last_status is not None:
            err_msg = (
                f"Groq API error: {last_status} - All models unavailable "
                f"(classification={last_classification.value if last_classification else 'unknown'}). "
                f"Tried: {ordered_models}"
                + ("; OpenAI fallback not configured" if not self._openai_api_key else "")
            )
        else:
            err_msg = (
                f"All models unavailable (last status={last_status}, "
                f"classification={last_classification.value if last_classification else 'unknown'}). "
                f"Tried: {ordered_models}"
                + ("; OpenAI fallback not configured" if not self._openai_api_key else "")
            )

        raise GroqLLMClientError(
            err_msg,
            model=last_model,
            status_code=last_status,
            classification=last_classification,
        )

    def _invoke_openai_fallback(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int,
        last_status: int | None,
        last_classification: FailureClassification | None,
        fallback_reason: str,
    ) -> dict:
        """Execute OpenAI fallback chat completion with full observability."""
        attempt_timeout = self._attempt_timeout(self._openai_model)
        fallback_start = time.monotonic()
        classification_str = last_classification.value if last_classification else "unknown"

        logger.warning(
            "Provider fallback initiated: target_provider=openai, target_model=%s, "
            "failure_classification=%s, fallback_reason=%s",
            self._openai_model,
            classification_str,
            fallback_reason,
        )

        try:
            result = self._call_openai_chat_completions(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
                timeout=attempt_timeout,
            )
            elapsed_ms = (time.monotonic() - fallback_start) * 1000
            logger.info(
                "Provider fallback succeeded: provider=openai, model=%s, "
                "failure_classification=%s, fallback_reason=%s, latency_ms=%.1f",
                self._openai_model,
                classification_str,
                fallback_reason,
                elapsed_ms,
            )
            return result
        except httpx.HTTPStatusError as e:
            elapsed_ms = (time.monotonic() - fallback_start) * 1000
            logger.error(
                "Provider fallback failed: provider=openai, model=%s, "
                "status=%s, latency_ms=%.1f, error=%s",
                self._openai_model,
                e.response.status_code,
                elapsed_ms,
                e.response.text[:200],
            )
            raise GroqLLMClientError(
                f"OpenAI fallback error: {e.response.status_code} - {e.response.text}",
                model=self._openai_model,
                status_code=e.response.status_code,
                classification=self._classify_error(e, e.response.status_code, e.response),
            ) from e
        except httpx.TimeoutException as e:
            elapsed_ms = (time.monotonic() - fallback_start) * 1000
            logger.error(
                "Provider fallback timeout: provider=openai, model=%s, "
                "timeout=%.1fs, latency_ms=%.1f",
                self._openai_model,
                self._timeout,
                elapsed_ms,
            )
            raise GroqLLMClientError(
                f"OpenAI fallback timeout after {self._timeout}s on model={self._openai_model}",
                model=self._openai_model,
                classification=FailureClassification.TRANSIENT_INFRA_ERROR,
            ) from e
        except httpx.ConnectError as e:
            elapsed_ms = (time.monotonic() - fallback_start) * 1000
            logger.error(
                "Provider fallback connection failed: provider=openai, model=%s, "
                "latency_ms=%.1f, error=%s",
                self._openai_model,
                elapsed_ms,
                e,
            )
            raise GroqLLMClientError(
                f"OpenAI fallback connection failed for model={self._openai_model}: {e}",
                model=self._openai_model,
                classification=FailureClassification.TRANSIENT_INFRA_ERROR,
            ) from e
        except Exception as e:
            elapsed_ms = (time.monotonic() - fallback_start) * 1000
            logger.error(
                "Provider fallback unexpected error: provider=openai, model=%s, "
                "latency_ms=%.1f, error=%s",
                self._openai_model,
                elapsed_ms,
                e,
            )
            raise

    def generate_tool_call(
        self,
        system_prompt: str,
        user_prompt: str,
        tools: list[dict[str, Any]],
        *,
        temperature: float = 0.2,
        model: str | None = None,
        max_tokens: int = 256,
        tool_choice: str | dict[str, Any] = "required",
    ) -> dict[str, Any]:
        """Force the model to call exactly one tool; return name + arguments.

        Returns:
            {"name": str, "arguments": dict}
        """
        models_to_try = self._build_model_chain(primary_override=model)

        if not models_to_try:
            if self._openai_api_key:
                return self._invoke_openai_tool_fallback(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    tools=tools,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    tool_choice=tool_choice,
                    last_status=404,
                    last_classification=FailureClassification.MODEL_UNAVAILABLE,
                    fallback_reason="All configured Groq models marked unavailable",
                )
            raise GroqLLMClientError(
                "All Groq models marked unavailable for tool-call and OpenAI fallback not configured",
                status_code=404,
                classification=FailureClassification.MODEL_UNAVAILABLE,
            )

        active_candidates: list[str] = []
        cooldown_candidates: list[tuple[str, float]] = []
        for m in models_to_try:
            cooling, remaining = self._health_registry.is_in_cooldown(m)
            if cooling:
                cooldown_candidates.append((m, remaining))
            else:
                active_candidates.append(m)

        if not active_candidates and cooldown_candidates and self._openai_api_key:
            cooldown_summary = ", ".join(f"{m} ({rem:.1f}s rem)" for m, rem in cooldown_candidates)
            logger.warning(
                "All Groq models in cooldown for tool-call: %s; fast-falling back to OpenAI model=%s",
                cooldown_summary,
                self._openai_model,
            )
            return self._invoke_openai_tool_fallback(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                tools=tools,
                temperature=temperature,
                max_tokens=max_tokens,
                tool_choice=tool_choice,
                last_status=429,
                last_classification=FailureClassification.RATE_LIMIT_EXHAUSTED,
                fallback_reason=f"All Groq models in cooldown: {cooldown_summary}",
            )

        ordered_models = active_candidates + [m for m, _ in cooldown_candidates]
        last_status: int | None = None
        last_classification: FailureClassification | None = None
        last_error: Exception | None = None
        groq_exhausted_retryable = False

        total_models = len(ordered_models)
        for idx, use_model in enumerate(ordered_models):
            cooling, remaining = self._health_registry.is_in_cooldown(use_model)
            if cooling and idx < total_models - 1:
                logger.info("Skipping tool-call model=%s in cooldown (%.1fs remaining)", use_model, remaining)
                continue

            lane_slot, attempt_timeout = self._begin_attempt(use_model)
            start_time = time.monotonic()
            try:
                result = self._call_tool_completions(
                    model=use_model,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    tools=tools,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    tool_choice=tool_choice,
                    timeout=attempt_timeout,
                )
                elapsed_ms = (time.monotonic() - start_time) * 1000
                self._health_registry.record_success(use_model)
                logger.info("Tool-call succeeded: provider=groq, model=%s, latency_ms=%.1f", use_model, elapsed_ms)
                return result

            except httpx.HTTPStatusError as e:
                status = e.response.status_code
                last_status = status
                last_error = e
                classification = self._classify_error(e, status, e.response)
                last_classification = classification

                if classification == FailureClassification.RATE_LIMIT_EXHAUSTED:
                    retry_after_raw = e.response.headers.get("retry-after", "")
                    try:
                        wait = float(retry_after_raw) if retry_after_raw else None
                    except (ValueError, TypeError):
                        wait = None
                    cooldown = self._health_registry.record_429(use_model, wait)
                    if wait is not None and 0 < wait <= 2.0:
                        self._sleep_within_budget(wait)
                    groq_exhausted_retryable = True
                    logger.warning("HTTP %s rate limit on tool-call model=%s, cooldown=%.1fs", status, use_model, cooldown)
                    continue

                if classification == FailureClassification.MODEL_UNAVAILABLE:
                    self._health_registry.mark_unavailable(use_model, reason=f"HTTP {status} model_not_found")
                    groq_exhausted_retryable = True
                    logger.warning("Model '%s' returned 404 for tool-call; excluded from active chain", use_model)
                    continue

                if classification == FailureClassification.AUTH_ERROR:
                    logger.error("Groq authentication failure on tool-call model=%s", use_model)
                    groq_exhausted_retryable = True
                    break

                if classification == FailureClassification.TRANSIENT_INFRA_ERROR:
                    groq_exhausted_retryable = True
                    logger.warning("Transient error HTTP %s on tool-call model=%s", status, use_model)
                    continue

                if classification == FailureClassification.INVALID_RESPONSE:
                    groq_exhausted_retryable = True
                    continue

                raise GroqLLMClientError(
                    f"Groq API error: {status} - {e.response.text}",
                    model=use_model,
                    status_code=status,
                    classification=classification,
                ) from e

            except (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError) as e:
                last_error = e
                last_classification = FailureClassification.TRANSIENT_INFRA_ERROR
                groq_exhausted_retryable = True
                logger.warning("Groq API transport error on tool-call model=%s: %s", use_model, e)
                continue

            except GroqLLMClientError as e:
                last_error = e
                last_classification = FailureClassification.INVALID_RESPONSE
                groq_exhausted_retryable = True
                logger.warning("Tool-call failed on model=%s (%s), trying next", use_model, e)
                continue
            finally:
                lane_slot.release()

        if groq_exhausted_retryable and self._openai_api_key:
            fallback_reason = (
                f"Groq tool-call chain exhausted (last_status={last_status}, "
                f"classification={last_classification.value if last_classification else 'unknown'})"
            )
            return self._invoke_openai_tool_fallback(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                tools=tools,
                temperature=temperature,
                max_tokens=max_tokens,
                tool_choice=tool_choice,
                last_status=last_status,
                last_classification=last_classification,
                fallback_reason=fallback_reason,
            )

        last_model = ordered_models[-1] if ordered_models else (model or self._model)
        if isinstance(last_error, httpx.TimeoutException):
            err_msg = f"Groq API timeout after {self._timeout}s on model={last_model}: {last_error}"
        elif isinstance(last_error, httpx.ConnectError):
            err_msg = f"Groq API connection failed for model={last_model}: {last_error}"
        elif last_status is not None:
            err_msg = (
                f"Groq API error: {last_status} - All models unavailable for tool-call "
                f"(classification={last_classification.value if last_classification else 'unknown'}). "
                f"Tried: {ordered_models}: {last_error}"
                + ("; OpenAI fallback not configured" if not self._openai_api_key else "")
            )
        else:
            err_msg = (
                f"All models unavailable for tool-call (last status={last_status}, "
                f"classification={last_classification.value if last_classification else 'unknown'}): {last_error}"
                + ("; OpenAI fallback not configured" if not self._openai_api_key else "")
            )

        raise GroqLLMClientError(
            err_msg,
            model=last_model,
            status_code=last_status,
            classification=last_classification,
        )

    def _invoke_openai_tool_fallback(
        self,
        system_prompt: str,
        user_prompt: str,
        tools: list[dict[str, Any]],
        temperature: float,
        max_tokens: int,
        tool_choice: str | dict[str, Any],
        last_status: int | None,
        last_classification: FailureClassification | None,
        fallback_reason: str,
    ) -> dict[str, Any]:
        """Execute OpenAI tool-call fallback with full observability."""
        attempt_timeout = self._attempt_timeout(self._openai_model)
        fallback_start = time.monotonic()
        classification_str = last_classification.value if last_classification else "unknown"

        logger.warning(
            "Provider tool-call fallback initiated: target_provider=openai, target_model=%s, "
            "failure_classification=%s, fallback_reason=%s",
            self._openai_model,
            classification_str,
            fallback_reason,
        )

        try:
            result = self._call_openai_tool_completions(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                tools=tools,
                temperature=temperature,
                max_tokens=max_tokens,
                tool_choice=tool_choice,
                timeout=attempt_timeout,
            )
            elapsed_ms = (time.monotonic() - fallback_start) * 1000
            logger.info(
                "Provider tool-call fallback succeeded: provider=openai, model=%s, "
                "failure_classification=%s, fallback_reason=%s, latency_ms=%.1f",
                self._openai_model,
                classification_str,
                fallback_reason,
                elapsed_ms,
            )
            return result
        except Exception as e:
            elapsed_ms = (time.monotonic() - fallback_start) * 1000
            logger.error(
                "Provider tool-call fallback failed: provider=openai, model=%s, "
                "latency_ms=%.1f, error=%s",
                self._openai_model,
                elapsed_ms,
                e,
            )
            raise GroqLLMClientError(
                f"OpenAI tool-call fallback failed: {e}",
                model=self._openai_model,
                classification=FailureClassification.TRANSIENT_INFRA_ERROR,
            ) from e

    @classmethod
    def _error_code(cls, response: httpx.Response | None) -> str:
        if response is None:
            return ""
        try:
            data = response.json()
            err = data.get("error", {})
            if isinstance(err, dict):
                return str(err.get("code", "") or err.get("type", "") or "")
            return ""
        except Exception:
            return ""

    @classmethod
    def _classify_error(
        cls,
        exc: Exception | None = None,
        status: int | None = None,
        response: httpx.Response | None = None,
    ) -> FailureClassification:
        error_code = cls._error_code(response)

        if status in (413, 429) or error_code == "rate_limit_exceeded":
            return FailureClassification.RATE_LIMIT_EXHAUSTED
        if status == 404 or error_code == "model_not_found":
            return FailureClassification.MODEL_UNAVAILABLE
        if status in (401, 403) or error_code in ("invalid_api_key", "unauthorized", "permission_denied"):
            return FailureClassification.AUTH_ERROR
        if (status is not None and status >= 500) or isinstance(
            exc, (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError)
        ):
            return FailureClassification.TRANSIENT_INFRA_ERROR
        if isinstance(exc, GroqLLMClientError) and ("Failed to parse JSON" in str(exc) or "tool" in str(exc)):
            return FailureClassification.INVALID_RESPONSE
        if status == 400 and error_code == "json_validate_failed":
            return FailureClassification.INVALID_RESPONSE
        if status is not None and 400 <= status < 500:
            return FailureClassification.CLIENT_ERROR
        return FailureClassification.TRANSIENT_INFRA_ERROR

    @classmethod
    def _should_fallback_status(cls, status: int, response: httpx.Response) -> bool:
        classification = cls._classify_error(status=status, response=response)
        return classification in (
            FailureClassification.RATE_LIMIT_EXHAUSTED,
            FailureClassification.MODEL_UNAVAILABLE,
            FailureClassification.AUTH_ERROR,
            FailureClassification.TRANSIENT_INFRA_ERROR,
            FailureClassification.INVALID_RESPONSE,
        )

    @classmethod
    def _is_capacity_error(cls, status: int, response: httpx.Response) -> bool:
        return cls._classify_error(status=status, response=response) == FailureClassification.RATE_LIMIT_EXHAUSTED

    def _build_model_chain(self, primary_override: str | None = None) -> list[str]:
        """Build ordered list of available models to try: primary + fallbacks without duplicates.

        Filters out models marked permanently unavailable in the health registry.
        """
        primary = primary_override or self._model
        chain: list[str] = [primary]
        for model in self._fallback_models:
            if model not in chain:
                chain.append(model)
        return self._health_registry.filter_active_chain(chain)

    def _attempt_timeout(self, model: str) -> float | None:
        """Per-request timeout for the next upstream attempt under the active budget.

        Returns None when no budget is active or the client timeout is already
        tighter (requests then use the client's configured timeout). Raises
        BUDGET_EXHAUSTED when the caller is gone or too little time is left
        for a meaningful attempt, so the chain stops instead of overrunning
        the caller's deadline.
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
        if remaining < MIN_ATTEMPT_SECONDS:
            raise GroqLLMClientError(
                f"LLM budget exhausted before model={model} "
                f"(remaining={max(remaining, 0.0):.2f}s)",
                model=model,
                classification=FailureClassification.BUDGET_EXHAUSTED,
            )
        if remaining >= self._timeout:
            return None
        return remaining

    def _acquire_lane_slot(self, model: str) -> threading.Semaphore:
        """Acquire a concurrency slot for the active lane; fail fast when saturated."""
        budget = current_llm_budget()
        lane = budget.lane if budget is not None else LANE_BATCH
        if lane == LANE_LIVE:
            semaphore, wait = _GROQ_LIVE_SEMAPHORE, _LIVE_ACQUIRE_TIMEOUT
        else:
            semaphore, wait = _GROQ_SEMAPHORE, _BATCH_ACQUIRE_TIMEOUT
        remaining = budget.remaining() if budget is not None else None
        if remaining is not None:
            wait = max(0.0, min(wait, remaining - MIN_ATTEMPT_SECONDS))
        if not semaphore.acquire(timeout=wait):
            raise GroqLLMClientError(
                f"LLM {lane} lane saturated (waited {wait:.1f}s) for model={model}",
                model=model,
                classification=FailureClassification.LANE_SATURATED,
            )
        return semaphore

    def _begin_attempt(self, model: str) -> tuple[threading.Semaphore, float | None]:
        """Budget pre-check, lane slot, then the timeout left *after* queueing."""
        self._attempt_timeout(model)
        slot = self._acquire_lane_slot(model)
        try:
            return slot, self._attempt_timeout(model)
        except BaseException:
            slot.release()
            raise

    @staticmethod
    def _sleep_within_budget(seconds: float) -> None:
        """Retry backoff that never sleeps past the caller's deadline."""
        remaining = remaining_llm_budget()
        if remaining is not None:
            seconds = min(seconds, remaining - MIN_ATTEMPT_SECONDS)
        if seconds > 0:
            time.sleep(seconds)

    @staticmethod
    def _timeout_kwargs(timeout: float | None) -> dict[str, Any]:
        if timeout is None:
            return {}
        return {"timeout": httpx.Timeout(timeout, connect=min(10.0, timeout))}

    def _openai_headers(self) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self._openai_api_key}",
        }

    def _call_chat_completions(
        self,
        model: str,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int = 4096,
        timeout: float | None = None,
    ) -> dict:
        """Call the Groq chat completions endpoint with JSON mode."""
        url = f"{self._base_url}/chat/completions"
        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if self._use_json_response_format:
            payload["response_format"] = {"type": "json_object"}

        logger.debug(f"Calling Groq API: model={model}, url={url}")

        response = self._client.post(url, json=payload, **self._timeout_kwargs(timeout))
        response.raise_for_status()

        response_data = response.json()
        content = response_data["choices"][0]["message"]["content"]

        logger.debug(f"Groq API success: model={model}")
        return self._parse_json_content(content, model)

    def _call_openai_chat_completions(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int = 4096,
        timeout: float | None = None,
    ) -> dict:
        """Same prompt as Groq, via OpenAI ChatGPT (interview OPENAI_API_KEY)."""
        model = self._openai_model
        url = f"{self._openai_base_url}/chat/completions"
        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if self._use_json_response_format:
            payload["response_format"] = {"type": "json_object"}

        logger.info("Calling OpenAI fallback: model=%s url=%s", model, url)
        response = self._client.post(
            url,
            json=payload,
            headers=self._openai_headers(),
            **self._timeout_kwargs(timeout),
        )
        response.raise_for_status()
        content = response.json()["choices"][0]["message"]["content"]
        return self._parse_json_content(content, model)

    def _call_tool_completions(
        self,
        model: str,
        system_prompt: str,
        user_prompt: str,
        tools: list[dict[str, Any]],
        temperature: float,
        max_tokens: int,
        tool_choice: str | dict[str, Any],
        timeout: float | None = None,
    ) -> dict[str, Any]:
        url = f"{self._base_url}/chat/completions"
        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
            "tools": tools,
            "tool_choice": tool_choice,
        }
        response = self._client.post(url, json=payload, **self._timeout_kwargs(timeout))
        response.raise_for_status()
        return self._parse_tool_message(response.json()["choices"][0]["message"], model)

    def _call_openai_tool_completions(
        self,
        system_prompt: str,
        user_prompt: str,
        tools: list[dict[str, Any]],
        temperature: float,
        max_tokens: int,
        tool_choice: str | dict[str, Any],
        timeout: float | None = None,
    ) -> dict[str, Any]:
        model = self._openai_model
        url = f"{self._openai_base_url}/chat/completions"
        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
            "tools": tools,
            "tool_choice": tool_choice,
        }
        response = self._client.post(
            url,
            json=payload,
            headers=self._openai_headers(),
            **self._timeout_kwargs(timeout),
        )
        response.raise_for_status()
        return self._parse_tool_message(response.json()["choices"][0]["message"], model)

    def _parse_tool_message(self, message: dict[str, Any], model: str) -> dict[str, Any]:
        tool_calls = message.get("tool_calls") or []
        if not tool_calls:
            raise GroqLLMClientError(
                f"Model={model} returned no tool_calls",
                model=model,
            )
        call = tool_calls[0]
        fn = call.get("function") or {}
        name = str(fn.get("name") or "").strip()
        raw_args = fn.get("arguments") or "{}"
        if isinstance(raw_args, dict):
            arguments = raw_args
        else:
            try:
                arguments = json.loads(raw_args)
            except json.JSONDecodeError as exc:
                raise GroqLLMClientError(
                    f"Failed to parse tool arguments from model={model}: {raw_args!r}",
                    model=model,
                ) from exc
        if not name:
            raise GroqLLMClientError(
                f"Empty tool name from model={model}",
                model=model,
            )
        if not isinstance(arguments, dict):
            raise GroqLLMClientError(
                f"Tool arguments must be an object (model={model})",
                model=model,
            )
        return {"name": name, "arguments": arguments}

    def _parse_json_content(self, content: str, model: str) -> dict:
        """Parse JSON from the LLM response content."""
        try:
            return json.loads(content)
        except json.JSONDecodeError:
            pass

        start = content.find("{")
        end = content.rfind("}")
        if start != -1 and end != -1 and end > start:
            try:
                return json.loads(content[start : end + 1])
            except json.JSONDecodeError:
                pass

        raise GroqLLMClientError(
            f"Failed to parse JSON from model={model}: {content[:200]}",
            model=model,
        )
