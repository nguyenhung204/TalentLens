"""AnthropicChatClient - Claude Messages API adapter used ONLY as the standby provider.

Same ``generate_json`` surface as :class:`OpenAIChatClient`, so the OpenAI client can
hand the call over when its own chain is exhausted (see ``fallback.py``). One model per
call (heavy or fast role); no model chain, no same-model retry: this is the last resort.

Claude has no ``response_format``: a JSON-only instruction is appended to the system
prompt and the tolerant ``parse_json_content`` extracts the object (code fences, prose).
Assistant prefill is not used. A 400 that names a parameter the model refuses
(``temperature``, ``effort`` ...) is learned per model and retried at once.
Every call runs under the caller's ``llm_call_budget`` and a lane slot on this endpoint.
The key lives only in the httpx client headers (never logged, repr'd or in exceptions).
"""

from __future__ import annotations

import logging
import re
import threading
import time
from typing import Any

import httpx

from .attempts import attempt_timeout, begin_attempt
from .classification import TRANSPORT_ERRORS
from .errors import FailureClassification, LLMClientError
from .lanes import provider_endpoint_key
from .parsing import PARSE_ERROR_PREFIX, parse_json_content
from .settings import (
    DEFAULT_FALLBACK_FAST_MODEL,
    DEFAULT_FALLBACK_HEAVY_MODEL,
    fallback_api_key_from_env,
    load_fallback_settings,
)

logger = logging.getLogger(__name__)

ANTHROPIC_VERSION = "2023-06-01"
JSON_ONLY_INSTRUCTION = (
    "\n\nRespond with ONE valid JSON object only: no prose before or after it, "
    "no markdown code fences. The top level must be an object even if the task above says "
    "to return an array: then put the array under a key named after its items, plural "
    '(for example "skills").'
)
_CONNECT_TIMEOUT_SECONDS = 10.0
_LOG_BODY_CHARS = 200
_EXC_BODY_CHARS = 500
_MAX_ADAPTATIONS = 2
# Claude writes longer JSON than the OpenAI models the callers sized max_tokens for (measured:
# 3806 of 4096 used on a JD-match call). max_tokens is only a cap, so give it 50% headroom.
_MAX_TOKENS_HEADROOM = 1.5
_ADAPTABLE_PARAMS = ("temperature", "top_p", "effort", "output_config", "thinking")
_SAMPLING_PARAMS = ("temperature",)
# Current Claude generations (5.x) reject non-default sampling parameters.
_NO_SAMPLING_RE = re.compile(r"^claude-[a-z]+-5(?:-|$)")


def thinking_param(model: str) -> dict[str, str] | None:
    """Thinking is pure cost for a JSON-only standby call: it eats ``max_tokens`` and money.

    Haiku 5.x accepts ``disabled``; Sonnet 5.5 rejects it (400) and takes ``between_tools``.
    Other models: omit the parameter (their default applies).
    """
    if re.match(r"^claude-haiku-5(?:-|$)", model):
        return {"type": "disabled"}
    if re.match(r"^claude-sonnet-5-5(?:-|$)", model):
        return {"type": "between_tools"}
    return None


class ClaudeParamOverrides:
    """Request parameters a Claude model refused (thread-safe, shared per process)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._dropped: dict[str, set[str]] = {}

    def dropped(self, model: str) -> frozenset[str]:
        with self._lock:
            return frozenset(self._dropped.get(model, ()))

    def record(self, model: str, param: str) -> bool:
        """Remember ``param`` as refused; False when it was already known."""
        with self._lock:
            known = self._dropped.setdefault(model, set())
            if param in known:
                return False
            known.add(param)
            return True

    def reset(self) -> None:
        with self._lock:
            self._dropped.clear()


claude_param_overrides = ClaudeParamOverrides()


def _error_message(response: httpx.Response) -> str:
    try:
        data = response.json()
        err = data.get("error") if isinstance(data, dict) else None
        if isinstance(err, dict):
            return str(err.get("message") or "")
    except Exception:  # noqa: BLE001
        pass
    return ""


def classify_anthropic_status(status: int, response: httpx.Response) -> FailureClassification:
    """HTTP status of the Messages API -> FailureClassification."""
    if status == 400 and "credit balance" in _error_message(response).lower():
        return FailureClassification.QUOTA_EXHAUSTED
    if status == 429:
        return FailureClassification.RATE_LIMIT_EXHAUSTED
    if status in (401, 403):
        return FailureClassification.AUTH_ERROR
    if status == 404:
        return FailureClassification.MODEL_UNAVAILABLE
    if status >= 500 or status in (408, 409):
        return FailureClassification.TRANSIENT_INFRA_ERROR  # includes 529 overloaded
    return FailureClassification.CLIENT_ERROR


def refused_param(response: httpx.Response) -> str | None:
    """Adaptable parameter a 400 ``invalid_request_error`` complains about."""
    text = _error_message(response).lower()
    for name in _ADAPTABLE_PARAMS:
        if name in text:
            return name
    return None


def extract_text(data: Any, model: str) -> str:
    """Concatenated ``text`` blocks of a Messages response (INVALID_RESPONSE when unusable)."""
    def invalid(reason: str) -> LLMClientError:
        return LLMClientError(
            f"{PARSE_ERROR_PREFIX} response from model={model}: {reason}",
            model=model,
            classification=FailureClassification.INVALID_RESPONSE,
        )

    if not isinstance(data, dict) or not isinstance(data.get("content"), list):
        raise invalid("no content")
    stop = data.get("stop_reason")
    if stop in ("refusal", "max_tokens"):
        raise invalid(f"stop_reason={stop}")
    parts = [
        b.get("text", "")
        for b in data["content"]
        if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)
    ]
    return "".join(parts)


class AnthropicChatClient:
    """Claude Messages API client exposing ``generate_json`` (standby provider)."""

    def __init__(
        self,
        api_key: str | None = None,
        heavy_model: str | None = None,
        fast_model: str | None = None,
        base_url: str | None = None,
        timeout: float = 60.0,
        effort: str | None = None,
        overrides: ClaudeParamOverrides | None = None,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        """Unset arguments come from the environment (``CLAUDE_API_KEY``, ``LLM_FALLBACK_*``)."""
        settings = load_fallback_settings()
        self._api_key = (api_key or fallback_api_key_from_env()).strip()
        self.heavy_model = heavy_model or settings.heavy_model or DEFAULT_FALLBACK_HEAVY_MODEL
        self.fast_model = fast_model or settings.fast_model or DEFAULT_FALLBACK_FAST_MODEL
        self._base_url = (base_url or settings.base_url).rstrip("/")
        self._timeout = timeout
        self._effort = settings.effort if effort is None else effort
        self._overrides = overrides or claude_param_overrides
        self._endpoint = provider_endpoint_key(self._base_url)
        headers = {"Content-Type": "application/json", "anthropic-version": ANTHROPIC_VERSION}
        if self._api_key:
            headers["x-api-key"] = self._api_key
        self._client = httpx.Client(
            timeout=httpx.Timeout(timeout, connect=_CONNECT_TIMEOUT_SECONDS),
            headers=headers,
            transport=transport,
        )
        logger.info(
            "AnthropicChatClient initialized: provider=anthropic heavy=%s fast=%s base_url=%s has_api_key=%s",
            self.heavy_model, self.fast_model, self._base_url, bool(self._api_key),
        )

    def __repr__(self) -> str:
        return (
            f"{type(self).__name__}(heavy={self.heavy_model!r}, fast={self.fast_model!r}, "
            f"base_url={self._base_url!r}, has_key={bool(self._api_key)})"
        )

    def describe(self) -> dict[str, Any]:
        """Startup-log friendly description (never contains the key)."""
        return {
            "provider": "anthropic",
            "base_url": self._base_url,
            "models": sorted({self.heavy_model, self.fast_model}),
            "has_key": bool(self._api_key),
        }

    def close(self) -> None:
        self._client.close()

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        """One Claude call returning a parsed JSON object (INVALID_RESPONSE when not JSON)."""
        use_model = model if model and model.startswith("claude") else self.heavy_model
        system = system_prompt + JSON_ONLY_INSTRUCTION
        slot, timeout = begin_attempt(self._endpoint, use_model, self._timeout)
        started = time.monotonic()
        try:
            data = self._post(use_model, system, user_prompt, temperature, max_tokens, timeout)
            result = parse_json_content(extract_text(data, use_model), use_model)
        except httpx.HTTPStatusError as exc:
            raise self._status_error(exc, use_model) from exc
        except TRANSPORT_ERRORS as exc:
            raise LLMClientError(
                f"Anthropic API transport error on model={use_model}: {type(exc).__name__}",
                model=use_model,
                classification=FailureClassification.TRANSIENT_INFRA_ERROR,
            ) from exc
        finally:
            slot.release()
        usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
        logger.info(
            "LLM json succeeded: provider=anthropic model=%s latency_ms=%.1f input_tokens=%s output_tokens=%s",
            use_model, (time.monotonic() - started) * 1000,
            usage.get("input_tokens"), usage.get("output_tokens"),
        )
        return result

    # -- transport -------------------------------------------------------------

    def _body(
        self, model: str, system: str, user: str, temperature: float, max_tokens: int
    ) -> dict[str, Any]:
        dropped = self._overrides.dropped(model)
        body: dict[str, Any] = {
            "model": model,
            "max_tokens": int(max_tokens * _MAX_TOKENS_HEADROOM),
            "system": system,
            "messages": [{"role": "user", "content": user}],
        }
        if "temperature" not in dropped and not _NO_SAMPLING_RE.match(model):
            body["temperature"] = temperature
        thinking = thinking_param(model)
        if thinking is not None and "thinking" not in dropped:
            body["thinking"] = thinking
        if self._effort and not dropped & {"effort", "output_config"}:
            body["output_config"] = {"effort": self._effort}
        return body

    def _post(
        self, model: str, system: str, user: str, temperature: float, max_tokens: int,
        timeout: float | None,
    ) -> dict[str, Any]:
        for adaptation in range(_MAX_ADAPTATIONS + 1):
            kwargs: dict[str, Any] = {}
            if timeout is not None:
                kwargs["timeout"] = httpx.Timeout(timeout, connect=min(_CONNECT_TIMEOUT_SECONDS, timeout))
            try:
                response = self._client.post(
                    f"{self._base_url}/v1/messages",
                    json=self._body(model, system, user, temperature, max_tokens),
                    **kwargs,
                )
                response.raise_for_status()
            except httpx.HTTPStatusError as exc:
                if adaptation < _MAX_ADAPTATIONS and self._learn(exc.response, model):
                    timeout = attempt_timeout(model, self._timeout)
                    continue
                raise
            try:
                data = response.json()
            except ValueError as exc:
                raise LLMClientError(
                    f"{PARSE_ERROR_PREFIX} response body from model={model}",
                    model=model,
                    classification=FailureClassification.INVALID_RESPONSE,
                ) from exc
            return data if isinstance(data, dict) else {}
        raise AssertionError("unreachable")  # pragma: no cover

    def _learn(self, response: httpx.Response, model: str) -> bool:
        if response.status_code != 400:
            return False
        param = refused_param(response)
        if param is None or not self._overrides.record(model, param):
            return False
        logger.warning("Claude model %s refused parameter %r; adapting and retrying", model, param)
        return True

    @staticmethod
    def _status_error(exc: httpx.HTTPStatusError, model: str) -> LLMClientError:
        response = exc.response
        status = response.status_code
        classification = classify_anthropic_status(status, response)
        logger.warning(
            "Anthropic API error HTTP %s on model=%s classification=%s: %s",
            status, model, classification.value, response.text[:_LOG_BODY_CHARS],
        )
        return LLMClientError(
            f"Anthropic API error: {status} on model={model} "
            f"(classification={classification.value}): {response.text[:_EXC_BODY_CHARS]}",
            model=model,
            status_code=status,
            classification=classification,
        )
