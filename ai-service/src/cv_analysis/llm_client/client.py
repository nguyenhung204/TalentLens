"""OpenAIChatClient - the single OpenAI chat-completions client of ai-service.

Runs a chain of OpenAI models (primary + other-family fallbacks with their
own TPM buckets). Every attempt runs under the caller's ``llm_call_budget``
(deadline + liveness) and holds a slot of that budget's lane on the endpoint.
OpenAI never "falls back" to itself: the only second chance is the next model
or one budget-bounded retry of the same model.

Request parameters adapt to the model family (``request_params``) and to
400 ``unsupported_*`` answers; failures are classified in ``classification``.
The API key lives only in the httpx client headers: it is never logged, put in
an exception, or shown by ``repr`` / :meth:`describe`.
"""

from __future__ import annotations

import logging
import random
import time
from typing import TYPE_CHECKING, Any, Callable

import httpx

from . import budget as _budget
from .attempts import attempt_timeout, begin_attempt, sleep_within_budget
from .budget import LANE_LIVE, current_llm_budget, remaining_llm_budget
from .chain_state import ChainState, chain_exhausted_error
from .classification import (
    TRANSPORT_ERRORS,
    classify_error,
    error_body,
    is_model_not_found,
    retry_after_seconds,
    unsupported_param,
)
from .errors import FailureClassification, LLMClientError
from .fallback import build_fallback_client, run_fallback_json
from .health import ModelHealthRegistry, model_health_registry
from .lanes import provider_endpoint_key
from .parsing import extract_message, extract_usage, parse_json_content, parse_tool_message
from .request_params import (
    DEFAULT_REASONING_HEADROOM,
    ParamOverrides,
    build_params,
    ensure_json_word,
    param_overrides,
)
from .settings import api_key_from_env, load_settings
from .usage_ledger import current_usage_scope, record_llm_usage

if TYPE_CHECKING:  # pragma: no cover
    from .anthropic_chat import AnthropicChatClient

logger = logging.getLogger(__name__)

_BuildBody = Callable[[str], "dict[str, Any]"]
_Parse = Callable[["dict[str, Any]", str], Any]

_CONNECT_TIMEOUT_SECONDS = 10.0
_LOG_BODY_CHARS = 200
_EXC_BODY_CHARS = 500
_RETRY_BACKOFF_SECONDS = (0.5, 1.5)
_SHORT_RETRY_AFTER_MAX_SECONDS = 2.0
_LIVE_MIN_RETRY_BUDGET_SECONDS = 4.0
_MAX_PARAM_ADAPTATIONS = 2


class OpenAIChatClient:
    """OpenAI (or OpenAI-compatible proxy) chat client for CV, JD, interview, mail, rich-media."""

    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        base_url: str | None = None,
        timeout: float = 120.0,
        fallback_models: list[str] | None = None,
        use_json_response_format: bool = True,
        health_registry: ModelHealthRegistry | None = None,
        param_overrides_registry: ParamOverrides | None = None,
        fast_model: str | None = None,
        reasoning_effort: str | None = None,
        reasoning_headroom: int = DEFAULT_REASONING_HEADROOM,
        fallback_client: AnthropicChatClient | None = None,
        use_fallback: bool = True,
    ) -> None:
        """Initialize the client; unset arguments come from the environment.

        Args:
            api_key: Provider key (defaults to ``OPENAI_API_KEY``).
            model: Primary model (defaults to ``LLM_HEAVY_MODEL``).
            base_url: Base URL (defaults to ``OPENAI_BASE_URL``).
            timeout: Per-request timeout in seconds.
            fallback_models: Ordered fallback models ([] disables; default
                ``LLM_HEAVY_FALLBACK_MODELS``).
            use_json_response_format: Request ``json_object`` mode.
            health_registry: ModelHealthRegistry (defaults to shared singleton).
            param_overrides_registry: ParamOverrides (defaults to shared singleton).
            fast_model: Model for cheap sub-steps (defaults to ``LLM_FAST_MODEL``).
            reasoning_effort: Force an effort on reasoning models ('' = per family).
            reasoning_headroom: Extra completion tokens for reasoning models.
            fallback_client: Standby Claude client used only when the OpenAI chain is
                exhausted (``generate_json`` only). Default: built from the environment
                (``CLAUDE_API_KEY``, ``LLM_FALLBACK_*``); None when disabled/no key.
            use_fallback: False disables the standby provider entirely (tests, harness).
        """
        settings = load_settings()
        self._api_key = (api_key or api_key_from_env()).strip()
        self._model = model or settings.heavy_model
        self._base_url = (base_url or settings.base_url).rstrip("/")
        self._timeout = timeout
        self._fallback_models = (
            list(fallback_models)
            if fallback_models is not None
            else list(settings.heavy_fallback_models)
        )
        self._use_json_response_format = use_json_response_format
        self._health_registry = health_registry or model_health_registry
        self._overrides = param_overrides_registry or param_overrides
        self.fast_model: str = fast_model or settings.fast_model
        self._reasoning_effort = (
            settings.reasoning_effort if reasoning_effort is None else reasoning_effort
        )
        self._reasoning_headroom = reasoning_headroom
        self._endpoint = provider_endpoint_key(self._base_url)
        self._fallback = (
            (fallback_client or build_fallback_client()) if use_fallback else None
        )

        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        else:
            logger.warning(
                "OpenAIChatClient initialized without an API key. Set OPENAI_API_KEY; "
                "API calls will fail with 401 Unauthorized."
            )
        self._client = httpx.Client(
            timeout=httpx.Timeout(self._timeout, connect=_CONNECT_TIMEOUT_SECONDS),
            headers=headers,
        )
        logger.info(
            "OpenAIChatClient initialized: provider=openai model=%s base_url=%s "
            "fallback_chain_size=%d json_response_format=%s has_api_key=%s",
            self._model,
            self._base_url,
            len(self._fallback_models),
            self._use_json_response_format,
            bool(self._api_key),
        )

    def __repr__(self) -> str:
        return (
            f"{type(self).__name__}(model={self._model!r}, base_url={self._base_url!r}, "
            f"has_key={bool(self._api_key)})"
        )

    def describe(self) -> dict[str, Any]:
        """Startup-log friendly description (never contains the key)."""
        return {
            "provider": "openai",
            "base_url": self._base_url,
            "models": [self._model, *self._fallback_models],
            "has_key": bool(self._api_key),
            "fallback": self._fallback.describe() if self._fallback is not None else None,
        }

    # -- Registry helpers ----------------------------------------------------

    @classmethod
    def reset_health_registry(cls) -> None:
        """Reset the shared model health registry state."""
        model_health_registry.reset()

    @classmethod
    def reset_param_overrides(cls) -> None:
        """Forget every parameter a model refused (shared registry)."""
        param_overrides.reset()

    def is_model_available(self, model: str) -> bool:
        return self._health_registry.is_available(model)

    def mark_model_unavailable(self, model: str, reason: str = "manual") -> None:
        self._health_registry.mark_unavailable(model, reason)

    def close(self) -> None:
        """Close the pooled HTTP connections."""
        self._client.close()

    # -- Public API ----------------------------------------------------------

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        """Generate a JSON object through the model chain."""
        system = system_prompt
        extra: dict[str, Any] = {}
        if self._use_json_response_format:
            system = ensure_json_word(system_prompt, user_prompt)
            extra["response_format"] = {"type": "json_object"}

        def build(use_model: str) -> dict[str, Any]:
            return self._body(use_model, system, user_prompt, temperature, max_tokens, extra)

        try:
            return self._run_chain(
                "json", model, build,
                lambda message, m: parse_json_content(message.get("content"), m),
                prompt_chars=len(system) + len(user_prompt),
            )
        except LLMClientError as exc:
            if self._fallback is None:
                raise
            return run_fallback_json(
                self._fallback, exc,
                system_prompt=system_prompt, user_prompt=user_prompt,
                temperature=temperature, max_tokens=max_tokens,
                use_fast_model=model is not None and model == self.fast_model != self._model,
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
        extra = {"tools": tools, "tool_choice": tool_choice}

        def build(use_model: str) -> dict[str, Any]:
            return self._body(use_model, system_prompt, user_prompt, temperature, max_tokens, extra)

        return self._run_chain(
            "tool-call", model, build, parse_tool_message,
            prompt_chars=len(system_prompt) + len(user_prompt),
        )

    # -- Chain orchestration -------------------------------------------------

    def _run_chain(
        self,
        operation: str,
        primary_override: str | None,
        build_body: _BuildBody,
        parse: _Parse,
        *,
        prompt_chars: int = 0,
    ) -> Any:
        """Primary model, then fallbacks, under the active budget/lane."""
        models_to_try = self._build_model_chain(primary_override=primary_override)
        if not models_to_try:
            raise LLMClientError(
                f"All configured models marked unavailable ({operation})",
                status_code=404,
                classification=FailureClassification.MODEL_UNAVAILABLE,
            )
        active: list[str] = []
        cooling: list[str] = []
        for candidate in models_to_try:
            bucket = cooling if self._health_registry.is_in_cooldown(candidate)[0] else active
            bucket.append(candidate)
        ordered = active + cooling

        state = ChainState()
        total = len(ordered)
        for idx, use_model in enumerate(ordered):
            is_cooling, remaining = self._health_registry.is_in_cooldown(use_model)
            if is_cooling and idx < total - 1:
                logger.info("Skipping %s model=%s in cooldown (%.1fs remaining)", operation, use_model, remaining)
                continue
            done, value = self._try_model(
                operation, use_model, build_body, parse, state, (idx, total), prompt_chars
            )
            if done:
                return value
            if value:  # stop flag (auth failure)
                break
        raise chain_exhausted_error(
            operation, ordered, primary_override, state,
            default_model=self._model, client_timeout=self._timeout,
        )

    def _try_model(
        self,
        operation: str,
        model: str,
        build_body: _BuildBody,
        parse: _Parse,
        state: ChainState,
        position: tuple[int, int],
        prompt_chars: int,
    ) -> tuple[bool, Any]:
        """One model, at most one same-model retry: ``(True, result)`` or ``(False, stop)``."""
        retried = False
        while True:
            slot, timeout = begin_attempt(self._endpoint, model, self._timeout)
            started = time.monotonic()
            wait: float | None = None
            try:
                message, usage = self._post_chat(model, build_body, timeout)
                result = parse(message, model)
                self._health_registry.record_success(model)
                latency_ms = (time.monotonic() - started) * 1000
                cost = record_llm_usage(model, usage, latency_ms)
                scope = current_usage_scope()
                logger.info(
                    "LLM %s succeeded: provider=openai model=%s latency_ms=%.1f "
                    "prompt_tokens=%s completion_tokens=%s reasoning_tokens=%s "
                    "cached_tokens=%s cost_usd=%s tag=%s",
                    operation, model, latency_ms,
                    usage["prompt_tokens"], usage["completion_tokens"], usage["reasoning_tokens"],
                    usage["cached_tokens"], "-" if cost is None else f"{cost:.6f}",
                    scope.tag if scope else "-",
                )
                return True, result
            except httpx.HTTPStatusError as exc:
                wait = self._record_status_error(exc, model, state, prompt_chars)
            except TRANSPORT_ERRORS as exc:
                state.last_error = exc
                state.last_classification = FailureClassification.TRANSIENT_INFRA_ERROR
                wait = random.uniform(*_RETRY_BACKOFF_SECONDS)
                logger.warning(
                    "Transport error on %s model=%s: %s (%d/%d)",
                    operation, model, exc, position[0] + 1, position[1],
                )
            except LLMClientError as exc:
                if exc.classification != FailureClassification.INVALID_RESPONSE:
                    raise
                state.last_error = exc
                state.last_classification = FailureClassification.INVALID_RESPONSE
                logger.warning(
                    "Invalid %s response from model=%s, trying next (%d/%d)",
                    operation, model, position[0] + 1, position[1],
                )
            finally:
                slot.release()
            if state.last_classification == FailureClassification.AUTH_ERROR:
                return False, True
            if wait is None or retried or not self._can_retry(wait):
                return False, False
            retried = True
            logger.info("Retrying %s on model=%s after %.2fs", operation, model, wait)
            sleep_within_budget(wait)

    @staticmethod
    def _can_retry(wait: float) -> bool:
        """A same-model retry must leave room for two real attempts in the budget."""
        remaining = remaining_llm_budget()
        if remaining is None:
            return True
        needed = wait + 2 * _budget.MIN_ATTEMPT_SECONDS
        active = current_llm_budget()
        if active is not None and active.lane == LANE_LIVE:
            needed = max(needed, _LIVE_MIN_RETRY_BUDGET_SECONDS)
        return remaining >= needed

    def _record_status_error(
        self,
        exc: httpx.HTTPStatusError,
        model: str,
        state: ChainState,
        prompt_chars: int,
    ) -> float | None:
        """Update chain state for an HTTP error; return a same-model retry wait (or None)."""
        response = exc.response
        status = response.status_code
        classification = classify_error(exc, status, response)
        state.last_status = status
        state.last_error = exc
        state.last_classification = classification
        body = response.text[:_LOG_BODY_CHARS]

        if classification == FailureClassification.QUOTA_EXHAUSTED:
            logger.error("OpenAI quota exhausted (HTTP %s) on model=%s; not trying other models", status, model)
            raise LLMClientError(
                f"OpenAI quota exhausted (HTTP {status}, insufficient_quota) on model={model}",
                model=model,
                status_code=status,
                classification=classification,
            ) from exc
        if classification == FailureClassification.RATE_LIMIT_EXHAUSTED:
            wait = retry_after_seconds(response)
            hint = wait + random.uniform(0.0, 0.5) if wait is not None else None
            cooldown = self._health_registry.record_429(model, hint)
            logger.warning("Rate limit (HTTP %s) on model=%s, cooldown=%.1fs: %s", status, model, cooldown, body)
            if wait is not None and wait <= _SHORT_RETRY_AFTER_MAX_SECONDS:
                return wait + random.uniform(0.0, 0.25)
            return None
        if classification == FailureClassification.MODEL_UNAVAILABLE:
            if is_model_not_found(status, response):
                self._health_registry.mark_unavailable(model, reason=f"HTTP {status} model_not_found")
            else:
                logger.warning("HTTP %s without model_not_found on model=%s: %s", status, model, body)
            return None
        if classification == FailureClassification.AUTH_ERROR:
            logger.error("Provider authentication failure (HTTP %s) on model=%s; aborting chain", status, model)
            return None
        if classification == FailureClassification.TRANSIENT_INFRA_ERROR:
            logger.warning("Retryable provider error (HTTP %s) on model=%s: %s", status, model, body)
            return random.uniform(*_RETRY_BACKOFF_SECONDS)
        if error_body(response).code == "context_length_exceeded":
            logger.error("Context length exceeded on model=%s (prompt_chars=%d)", model, prompt_chars)
        else:
            logger.error("Non-retryable client error (HTTP %s) on model=%s: %s", status, model, body)
        raise LLMClientError(
            f"OpenAI API error: {status} - {response.text[:_EXC_BODY_CHARS]}",
            model=model,
            status_code=status,
            classification=classification,
        ) from exc

    # -- Model chain / transport ---------------------------------------------

    def _build_model_chain(self, primary_override: str | None = None) -> list[str]:
        """Primary + fallbacks without duplicates, minus permanently unavailable models."""
        chain: list[str] = [primary_override or self._model]
        for model in self._fallback_models:
            if model not in chain:
                chain.append(model)
        return self._health_registry.filter_active_chain(chain)

    def _body(
        self,
        model: str,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int,
        extra: dict[str, Any],
    ) -> dict[str, Any]:
        return {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            **build_params(
                model,
                temperature=temperature,
                max_tokens=max_tokens,
                overrides=self._overrides.get(model),
                reasoning_effort=self._reasoning_effort,
                reasoning_headroom=self._reasoning_headroom,
            ),
            **extra,
        }

    def _post_chat(
        self, model: str, build_body: _BuildBody, timeout: float | None
    ) -> tuple[dict[str, Any], dict[str, int | None]]:
        """POST /chat/completions; learn from 400 ``unsupported_*`` and retry at once."""
        for adaptation in range(_MAX_PARAM_ADAPTATIONS + 1):
            kwargs: dict[str, Any] = {}
            if timeout is not None:
                kwargs["timeout"] = httpx.Timeout(timeout, connect=min(_CONNECT_TIMEOUT_SECONDS, timeout))
            try:
                response = self._client.post(
                    f"{self._base_url}/chat/completions", json=build_body(model), **kwargs
                )
                response.raise_for_status()
            except httpx.HTTPStatusError as exc:
                if adaptation < _MAX_PARAM_ADAPTATIONS and self._learn_from_400(exc.response, model):
                    timeout = attempt_timeout(model, self._timeout)  # still inside the budget
                    continue
                raise
            return extract_message(response, model), extract_usage(response)
        raise AssertionError("unreachable")  # pragma: no cover

    def _learn_from_400(self, response: httpx.Response, model: str) -> bool:
        if response.status_code != 400:
            return False
        param = unsupported_param(response)
        if param is None or not self._overrides.record_unsupported(model, param):
            return False
        logger.warning("Model %s refused parameter %r; adapting the request and retrying", model, param)
        return True

    def _parse_json_content(self, content: Any, model: str) -> dict:
        """Compatibility shim for callers/tests of the old private helper."""
        return parse_json_content(content, model)
