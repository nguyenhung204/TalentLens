"""GroqLLMClient - OpenAI-compatible chat client with model chain + provider fallback.

Tries the primary model and its Groq fallback chain; when that chain is
exhausted by capacity / transient failures it falls back to OpenAI ChatGPT
(OPENAI_API_KEY / INTERVIEW_LLM_* config) without shrinking prompts. The
provider fallback is skipped when it would hit the very endpoint the primary
chain already uses (an OpenAI-primary client must not call OpenAI twice).

Every attempt runs under the caller's ``llm_call_budget`` (deadline +
liveness) and holds a slot of that budget's lane on its provider endpoint.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, TypeVar

import httpx

from . import budget as _budget
from .budget import current_llm_budget, remaining_llm_budget
from .errors import FailureClassification, GroqLLMClientError
from .health import ModelHealthRegistry, model_health_registry
from .lanes import acquire_lane_slot, provider_endpoint_key
from .parsing import extract_message, parse_json_content, parse_tool_message

logger = logging.getLogger(__name__)

T = TypeVar("T")
# Attempt callable: (model, per-request timeout) -> result.
_Attempt = Callable[[str, "float | None"], T]

_TRANSPORT_ERRORS = (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError)
# Honour a short Retry-After inline (tool calls only; JSON calls rely on cooldowns).
_INLINE_RETRY_AFTER_MAX_SECONDS = 2.0
_CONNECT_TIMEOUT_SECONDS = 10.0
_LOG_BODY_CHARS = 200
_OPENAI_KEY_PREFIX = "sk-"


@dataclass
class _ChainState:
    last_status: int | None = None
    last_classification: FailureClassification | None = None
    last_error: Exception | None = None
    retryable: bool = False

    def classification_label(self) -> str:
        return self.last_classification.value if self.last_classification else "unknown"


class GroqLLMClient:
    """Groq Cloud (or any OpenAI-compatible) chat client used by CV + interview."""

    # Groq production model fallback chain (ordered by preference).
    # llama-3.1-8b-instant, llama-3.3-70b-versatile and qwen/qwen3-32b were
    # deprecated by Groq on 2026-06-17.
    FREE_MODELS = [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "qwen/qwen3.6-27b",
    ]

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
        """Initialize the client.

        Args:
            api_key: Primary API key (falls back to GROQ_API_KEY).
            model: Primary model.
            base_url: Primary OpenAI-compatible base URL.
            timeout: Request timeout in seconds.
            fallback_models: Ordered fallback models on the primary endpoint
                (defaults to FREE_MODELS; [] disables).
            use_json_response_format: Request json_object mode.
            openai_api_key: Provider-fallback key (defaults to OPENAI_API_KEY /
                INTERVIEW_LLM_API_KEY); only ``sk-`` keys enable the fallback.
            openai_base_url: Provider-fallback base URL.
            openai_model: Provider-fallback model.
            health_registry: ModelHealthRegistry (defaults to shared singleton).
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
        self._endpoint = provider_endpoint_key(self._base_url)
        self._openai_endpoint = provider_endpoint_key(self._openai_base_url)
        same_endpoint = self._openai_endpoint == self._endpoint
        if same_endpoint and openai_key:
            logger.info(
                "Provider fallback disabled: primary already targets %s", self._base_url
            )
        self._openai_api_key = (
            openai_key if openai_key.startswith(_OPENAI_KEY_PREFIX) and not same_endpoint else ""
        )

        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        else:
            logger.warning(
                "GroqLLMClient initialized without API key. Set GROQ_API_KEY environment "
                "variable or pass api_key parameter. API calls will fail with 401 Unauthorized."
            )
        self._client = httpx.Client(
            timeout=httpx.Timeout(self._timeout, connect=_CONNECT_TIMEOUT_SECONDS),
            headers=headers,
        )
        logger.info(
            "GroqLLMClient initialized: model=%s, base_url=%s, fallback_chain_size=%d, "
            "json_response_format=%s, has_api_key=%s, openai_fallback=%s (model=%s)",
            self._model,
            self._base_url,
            len(self._fallback_models),
            self._use_json_response_format,
            bool(self._api_key),
            bool(self._openai_api_key),
            self._openai_model if self._openai_api_key else "n/a",
        )

    # ── Registry helpers ────────────────────────────────────────────────────

    @classmethod
    def reset_health_registry(cls) -> None:
        """Reset the shared model health registry state."""
        model_health_registry.reset()

    def is_model_available(self, model: str) -> bool:
        return self._health_registry.is_available(model)

    def mark_model_unavailable(self, model: str, reason: str = "manual") -> None:
        self._health_registry.mark_unavailable(model, reason)

    def close(self) -> None:
        """Close the pooled HTTP connections."""
        self._client.close()

    # ── Public API ──────────────────────────────────────────────────────────

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        """Generate a JSON object; Groq chain first, then OpenAI on capacity failures."""
        payload = self._payload(system_prompt, user_prompt, temperature, max_tokens)
        if self._use_json_response_format:
            payload["response_format"] = {"type": "json_object"}

        def attempt(use_model: str, timeout: float | None) -> dict:
            message = self._post_chat(self._base_url, {**payload, "model": use_model}, None, timeout, use_model)
            return parse_json_content(message.get("content"), use_model)

        def provider_fallback(timeout: float | None) -> dict:
            model_name = self._openai_model
            message = self._post_chat(
                self._openai_base_url,
                {**payload, "model": model_name},
                self._openai_headers(),
                timeout,
                model_name,
            )
            return parse_json_content(message.get("content"), model_name)

        return self._run_chain(
            operation="json",
            primary_override=model,
            attempt=attempt,
            provider_fallback=provider_fallback,
            inline_retry_after=False,
        )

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
        """Force the model to call exactly one tool; return ``{"name", "arguments"}``."""
        payload = self._payload(system_prompt, user_prompt, temperature, max_tokens)
        payload["tools"] = tools
        payload["tool_choice"] = tool_choice

        def attempt(use_model: str, timeout: float | None) -> dict[str, Any]:
            message = self._post_chat(self._base_url, {**payload, "model": use_model}, None, timeout, use_model)
            return parse_tool_message(message, use_model)

        def provider_fallback(timeout: float | None) -> dict[str, Any]:
            model_name = self._openai_model
            message = self._post_chat(
                self._openai_base_url,
                {**payload, "model": model_name},
                self._openai_headers(),
                timeout,
                model_name,
            )
            return parse_tool_message(message, model_name)

        return self._run_chain(
            operation="tool-call",
            primary_override=model,
            attempt=attempt,
            provider_fallback=provider_fallback,
            inline_retry_after=True,
        )

    # ── Chain orchestration ─────────────────────────────────────────────────

    def _run_chain(
        self,
        *,
        operation: str,
        primary_override: str | None,
        attempt: _Attempt,
        provider_fallback: Callable[[float | None], T],
        inline_retry_after: bool,
    ) -> T:
        """Primary model chain → provider fallback, under the active budget/lane."""
        models_to_try = self._build_model_chain(primary_override=primary_override)
        if not models_to_try:
            reason = "All configured Groq models marked unavailable"
            if self._openai_api_key:
                return self._invoke_provider_fallback(
                    operation, provider_fallback, 404,
                    FailureClassification.MODEL_UNAVAILABLE, reason,
                )
            raise GroqLLMClientError(
                f"{reason} ({operation}) and OpenAI fallback not configured",
                status_code=404,
                classification=FailureClassification.MODEL_UNAVAILABLE,
            )

        active: list[str] = []
        cooling: list[tuple[str, float]] = []
        for candidate in models_to_try:
            is_cooling, remaining = self._health_registry.is_in_cooldown(candidate)
            if is_cooling:
                cooling.append((candidate, remaining))
            else:
                active.append(candidate)
        if not active and cooling and self._openai_api_key:
            summary = ", ".join(f"{m} ({rem:.1f}s rem)" for m, rem in cooling)
            return self._invoke_provider_fallback(
                operation, provider_fallback, 429,
                FailureClassification.RATE_LIMIT_EXHAUSTED,
                f"All Groq models in cooldown: {summary}",
            )

        ordered = active + [m for m, _ in cooling]
        state = _ChainState()
        total = len(ordered)
        for idx, use_model in enumerate(ordered):
            is_cooling, remaining = self._health_registry.is_in_cooldown(use_model)
            if is_cooling and idx < total - 1:
                logger.info("Skipping %s model=%s in cooldown (%.1fs remaining)", operation, use_model, remaining)
                continue
            slot, attempt_timeout = self._begin_attempt(self._endpoint, use_model)
            started = time.monotonic()
            try:
                result = attempt(use_model, attempt_timeout)
                self._health_registry.record_success(use_model)
                logger.info(
                    "LLM %s succeeded: provider=groq, model=%s, latency_ms=%.1f",
                    operation, use_model, (time.monotonic() - started) * 1000,
                )
                return result
            except httpx.HTTPStatusError as exc:
                if self._record_status_error(exc, use_model, state, inline_retry_after):
                    break
            except _TRANSPORT_ERRORS as exc:
                state.last_error = exc
                state.last_classification = FailureClassification.TRANSIENT_INFRA_ERROR
                state.retryable = True
                logger.warning("Transport error on %s model=%s: %s (%d/%d)", operation, use_model, exc, idx + 1, total)
            except GroqLLMClientError as exc:
                if exc.classification != FailureClassification.INVALID_RESPONSE:
                    raise
                state.last_error = exc
                state.last_classification = FailureClassification.INVALID_RESPONSE
                state.retryable = True
                logger.warning("Invalid %s response from model=%s, trying next (%d/%d)", operation, use_model, idx + 1, total)
            finally:
                slot.release()

        if state.retryable and self._openai_api_key:
            return self._invoke_provider_fallback(
                operation, provider_fallback, state.last_status, state.last_classification,
                f"Groq {operation} chain exhausted (last_status={state.last_status}, "
                f"classification={state.classification_label()})",
            )
        raise self._chain_error(operation, ordered, primary_override, state)

    def _record_status_error(
        self,
        exc: httpx.HTTPStatusError,
        model: str,
        state: _ChainState,
        inline_retry_after: bool,
    ) -> bool:
        """Update chain state for an HTTP error; True = stop the chain (auth)."""
        status = exc.response.status_code
        classification = self._classify_error(exc, status, exc.response)
        state.last_status = status
        state.last_error = exc
        state.last_classification = classification
        body = exc.response.text[:_LOG_BODY_CHARS]

        if classification == FailureClassification.RATE_LIMIT_EXHAUSTED:
            wait = self._retry_after_seconds(exc.response)
            cooldown = self._health_registry.record_429(model, wait)
            if inline_retry_after and wait is not None and 0 < wait <= _INLINE_RETRY_AFTER_MAX_SECONDS:
                self._sleep_within_budget(wait)
            logger.warning("Rate limit (HTTP %s) on model=%s, cooldown=%.1fs: %s", status, model, cooldown, body)
        elif classification == FailureClassification.MODEL_UNAVAILABLE:
            self._health_registry.mark_unavailable(model, reason=f"HTTP {status} model_not_found")
        elif classification == FailureClassification.AUTH_ERROR:
            logger.error("Provider authentication failure (HTTP %s) on model=%s; aborting chain", status, model)
            state.retryable = True
            return True
        elif classification in (
            FailureClassification.TRANSIENT_INFRA_ERROR,
            FailureClassification.INVALID_RESPONSE,
        ):
            logger.warning("Retryable provider error (HTTP %s) on model=%s: %s", status, model, body)
        else:
            logger.error("Non-retryable client error (HTTP %s) on model=%s: %s", status, model, body)
            raise GroqLLMClientError(
                f"Groq API error: {status} - {exc.response.text}",
                model=model,
                status_code=status,
                classification=classification,
            ) from exc
        state.retryable = True
        return False

    def _chain_error(
        self,
        operation: str,
        ordered: list[str],
        primary_override: str | None,
        state: _ChainState,
    ) -> GroqLLMClientError:
        last_model = ordered[-1] if ordered else (primary_override or self._model)
        scope = "" if operation == "json" else f" for {operation}"
        no_fallback = "" if self._openai_api_key else "; OpenAI fallback not configured"
        if isinstance(state.last_error, httpx.TimeoutException):
            message = f"Groq API timeout after {self._timeout}s on model={last_model}: {state.last_error}"
        elif isinstance(state.last_error, httpx.ConnectError):
            message = f"Groq API connection failed for model={last_model}: {state.last_error}"
        elif state.last_status is not None:
            message = (
                f"Groq API error: {state.last_status} - All models unavailable{scope} "
                f"(classification={state.classification_label()}). Tried: {ordered}{no_fallback}"
            )
        else:
            message = (
                f"All models unavailable{scope} (last status={state.last_status}, "
                f"classification={state.classification_label()}). Tried: {ordered}: "
                f"{state.last_error}{no_fallback}"
            )
        return GroqLLMClientError(
            message,
            model=last_model,
            status_code=state.last_status,
            classification=state.last_classification,
        )

    def _invoke_provider_fallback(
        self,
        operation: str,
        call: Callable[[float | None], T],
        last_status: int | None,
        last_classification: FailureClassification | None,
        fallback_reason: str,
    ) -> T:
        """OpenAI fallback under the same budget, on the OpenAI endpoint's lane."""
        model = self._openai_model
        classification = last_classification.value if last_classification else "unknown"
        logger.warning(
            "Provider fallback initiated (%s): target_provider=openai, target_model=%s, "
            "last_status=%s, failure_classification=%s, fallback_reason=%s",
            operation, model, last_status, classification, fallback_reason,
        )
        slot, attempt_timeout = self._begin_attempt(self._openai_endpoint, model)
        started = time.monotonic()
        try:
            result = call(attempt_timeout)
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            logger.error("Provider fallback failed: model=%s status=%s", model, status)
            raise GroqLLMClientError(
                f"OpenAI fallback error: {status} - {exc.response.text}",
                model=model,
                status_code=status,
                classification=self._classify_error(exc, status, exc.response),
            ) from exc
        except httpx.TimeoutException as exc:
            raise GroqLLMClientError(
                f"OpenAI fallback timeout after {self._timeout}s on model={model}",
                model=model,
                classification=FailureClassification.TRANSIENT_INFRA_ERROR,
            ) from exc
        except _TRANSPORT_ERRORS as exc:
            raise GroqLLMClientError(
                f"OpenAI fallback connection failed for model={model}: {exc}",
                model=model,
                classification=FailureClassification.TRANSIENT_INFRA_ERROR,
            ) from exc
        finally:
            slot.release()
        logger.info(
            "Provider fallback succeeded (%s): provider=openai, model=%s, latency_ms=%.1f",
            operation, model, (time.monotonic() - started) * 1000,
        )
        return result

    # ── Error classification ────────────────────────────────────────────────

    @classmethod
    def _error_code(cls, response: httpx.Response | None) -> str:
        if response is None:
            return ""
        try:
            data = response.json()
            err = data.get("error", {}) if isinstance(data, dict) else {}
            if isinstance(err, dict):
                return str(err.get("code", "") or err.get("type", "") or "")
            return ""
        except Exception:  # noqa: BLE001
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
        if (status is not None and status >= 500) or isinstance(exc, _TRANSPORT_ERRORS):
            return FailureClassification.TRANSIENT_INFRA_ERROR
        if isinstance(exc, GroqLLMClientError) and exc.classification is not None:
            return exc.classification
        if status == 400 and error_code == "json_validate_failed":
            return FailureClassification.INVALID_RESPONSE
        if status is not None and 400 <= status < 500:
            return FailureClassification.CLIENT_ERROR
        return FailureClassification.TRANSIENT_INFRA_ERROR

    @staticmethod
    def _retry_after_seconds(response: httpx.Response) -> float | None:
        raw = response.headers.get("retry-after", "")
        try:
            return float(raw) if raw else None
        except (ValueError, TypeError):
            return None

    # ── Budget / lane / transport ───────────────────────────────────────────

    def _build_model_chain(self, primary_override: str | None = None) -> list[str]:
        """Primary + fallbacks without duplicates, minus permanently unavailable models."""
        chain: list[str] = [primary_override or self._model]
        for model in self._fallback_models:
            if model not in chain:
                chain.append(model)
        return self._health_registry.filter_active_chain(chain)

    def _attempt_timeout(self, model: str) -> float | None:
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
        return None if remaining >= self._timeout else remaining

    def _begin_attempt(self, endpoint: str, model: str) -> tuple[threading.BoundedSemaphore, float | None]:
        """Budget pre-check, lane slot, then the timeout left *after* queueing."""
        self._attempt_timeout(model)
        slot = acquire_lane_slot(endpoint, model, current_llm_budget())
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
            seconds = min(seconds, remaining - _budget.MIN_ATTEMPT_SECONDS)
        if seconds > 0:
            time.sleep(seconds)

    @staticmethod
    def _payload(system_prompt: str, user_prompt: str, temperature: float, max_tokens: int) -> dict[str, Any]:
        return {
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
        }

    def _openai_headers(self) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self._openai_api_key}",
        }

    def _post_chat(
        self,
        base_url: str,
        payload: dict[str, Any],
        headers: dict[str, str] | None,
        timeout: float | None,
        model: str,
    ) -> dict[str, Any]:
        """POST /chat/completions and return ``choices[0].message``."""
        kwargs: dict[str, Any] = {}
        if headers is not None:
            kwargs["headers"] = headers
        if timeout is not None:
            kwargs["timeout"] = httpx.Timeout(timeout, connect=min(_CONNECT_TIMEOUT_SECONDS, timeout))
        response = self._client.post(f"{base_url}/chat/completions", json=payload, **kwargs)
        response.raise_for_status()
        return extract_message(response, model)

    def _parse_json_content(self, content: Any, model: str) -> dict:
        """Compatibility shim for callers/tests of the old private helper."""
        return parse_json_content(content, model)
