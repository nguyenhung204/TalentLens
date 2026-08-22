"""GroqLLMClient - Groq Cloud API client for CV analysis LLM inference.

Uses Groq's chat completions endpoint with JSON mode for fast,
structured output generation. Supports model fallback chain for
rate limit resilience and cost optimization.

When Groq is exhausted (rate limit / TPM / unavailable), falls back to
OpenAI ChatGPT using the same OPENAI_API_KEY / INTERVIEW_LLM_* config as
live interview — without shrinking prompts.
"""

from __future__ import annotations

import json
import logging
import os
from typing import Any

import httpx

logger = logging.getLogger(__name__)


class GroqLLMClientError(Exception):
    """Raised when GroqLLMClient encounters an unrecoverable error."""

    def __init__(self, message: str, model: str = "", status_code: int | None = None) -> None:
        super().__init__(message)
        self.model = model
        self.status_code = status_code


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
        """
        self._api_key = api_key or os.environ.get("GROQ_API_KEY", "")
        self._model = model
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._fallback_models = (
            fallback_models if fallback_models is not None else self.FREE_MODELS
        )
        self._use_json_response_format = use_json_response_format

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

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        """Generate a JSON response using Groq, then OpenAI on capacity failures.

        Tries the primary Groq model first. On HTTP 429/413 (rate limited / TPM),
        404 (model not found), or certain 400 codes, falls back to the next Groq
        model. Respects Retry-After header from 429 responses to avoid wasting
        calls against shared TPM budgets. After the Groq chain is exhausted,
        retries once via OpenAI ChatGPT when OPENAI_API_KEY is configured.
        """
        import time

        models_to_try = self._build_model_chain(primary_override=model)

        last_status: int | None = None
        groq_exhausted_retryable = False

        for model in models_to_try:
            try:
                return self._call_chat_completions(
                    model=model,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=temperature,
                    max_tokens=max_tokens,
                )
            except httpx.HTTPStatusError as e:
                status = e.response.status_code
                should_fallback = self._should_fallback_status(status, e.response)
                if should_fallback:
                    # Respect Retry-After if present (Groq sends it on 429).
                    # Cap at 5s to avoid blocking too long during batch CV imports.
                    if status == 429:
                        retry_after_raw = e.response.headers.get("retry-after", "")
                        try:
                            wait = min(float(retry_after_raw), 5.0)
                        except (ValueError, TypeError):
                            wait = 0.0
                        if wait > 0:
                            time.sleep(wait)
                    logger.warning(
                        f"HTTP {status} on model={model}, "
                        f"trying next ({models_to_try.index(model)+1}/{len(models_to_try)}): "
                        f"{e.response.text[:200]}"
                    )
                    last_status = status
                    groq_exhausted_retryable = True
                    continue
                if self._is_capacity_error(status, e.response) and self._openai_api_key:
                    last_status = status
                    groq_exhausted_retryable = True
                    break
                raise GroqLLMClientError(
                    f"Groq API error: {status} - {e.response.text}",
                    model=model,
                    status_code=status,
                ) from e
            except httpx.TimeoutException as e:
                raise GroqLLMClientError(
                    f"Groq API timeout after {self._timeout}s on model={model}",
                    model=model,
                ) from e
            except httpx.ConnectError as e:
                raise GroqLLMClientError(
                    f"Groq API connection failed for model={model}: {e}",
                    model=model,
                ) from e
            except GroqLLMClientError as e:
                if "Failed to parse JSON" in str(e):
                    logger.warning(
                        "Invalid JSON from model=%s, trying next (%d/%d)",
                        model,
                        models_to_try.index(model) + 1,
                        len(models_to_try),
                    )
                    groq_exhausted_retryable = True
                    continue
                raise

        if groq_exhausted_retryable and self._openai_api_key:
            try:
                logger.warning(
                    "Groq chain exhausted (last status=%s); falling back to OpenAI model=%s",
                    last_status,
                    self._openai_model,
                )
                return self._call_openai_chat_completions(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=temperature,
                    max_tokens=max_tokens,
                )
            except httpx.HTTPStatusError as e:
                raise GroqLLMClientError(
                    f"OpenAI fallback error: {e.response.status_code} - {e.response.text}",
                    model=self._openai_model,
                    status_code=e.response.status_code,
                ) from e
            except httpx.TimeoutException as e:
                raise GroqLLMClientError(
                    f"OpenAI fallback timeout after {self._timeout}s on model={self._openai_model}",
                    model=self._openai_model,
                ) from e
            except httpx.ConnectError as e:
                raise GroqLLMClientError(
                    f"OpenAI fallback connection failed for model={self._openai_model}: {e}",
                    model=self._openai_model,
                ) from e

        raise GroqLLMClientError(
            f"All models unavailable (last status={last_status}). Tried: {models_to_try}"
            + ("; OpenAI fallback not configured" if not self._openai_api_key else ""),
            model=models_to_try[-1] if models_to_try else "",
            status_code=last_status,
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
        """Force the model to call exactly one tool; return name + arguments.

        Returns:
            {"name": str, "arguments": dict}
        """
        models_to_try = self._build_model_chain(primary_override=model)
        last_status: int | None = None
        last_error: Exception | None = None
        groq_exhausted_retryable = False

        for use_model in models_to_try:
            try:
                return self._call_tool_completions(
                    model=use_model,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    tools=tools,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    tool_choice=tool_choice,
                )
            except httpx.HTTPStatusError as e:
                status = e.response.status_code
                last_status = status
                last_error = e
                should_fallback = self._should_fallback_status(status, e.response)
                if should_fallback:
                    groq_exhausted_retryable = True
                    logger.warning(
                        "HTTP %s on tool-call model=%s, trying next",
                        status,
                        use_model,
                    )
                    continue
                if self._is_capacity_error(status, e.response) and self._openai_api_key:
                    groq_exhausted_retryable = True
                    break
                raise GroqLLMClientError(
                    f"Groq API error: {status} - {e.response.text}",
                    model=use_model,
                    status_code=status,
                ) from e
            except (httpx.TimeoutException, httpx.ConnectError) as e:
                raise GroqLLMClientError(
                    f"Groq API transport error on model={use_model}: {e}",
                    model=use_model,
                ) from e
            except GroqLLMClientError as e:
                last_error = e
                groq_exhausted_retryable = True
                logger.warning(
                    "Tool-call failed on model=%s (%s), trying next",
                    use_model,
                    e,
                )
                continue

        if groq_exhausted_retryable and self._openai_api_key:
            try:
                logger.warning(
                    "Groq tool-call chain exhausted; falling back to OpenAI model=%s",
                    self._openai_model,
                )
                return self._call_openai_tool_completions(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    tools=tools,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    tool_choice=tool_choice,
                )
            except Exception as e:
                last_error = e
                logger.warning("OpenAI tool-call fallback failed: %s", e)

        raise GroqLLMClientError(
            f"All models unavailable for tool-call (last status={last_status}): {last_error}",
            model=models_to_try[-1] if models_to_try else "",
            status_code=last_status,
        )

    @classmethod
    def _error_code(cls, response: httpx.Response) -> str:
        try:
            return str(response.json().get("error", {}).get("code", "") or "")
        except Exception:
            return ""

    @classmethod
    def _should_fallback_status(cls, status: int, response: httpx.Response) -> bool:
        if status in cls._FALLBACK_STATUS_CODES:
            return True
        if status == 400:
            return cls._error_code(response) in cls._FALLBACK_ERROR_CODES
        return False

    @classmethod
    def _is_capacity_error(cls, status: int, response: httpx.Response) -> bool:
        if status in (413, 429):
            return True
        return cls._error_code(response) == "rate_limit_exceeded"

    def _build_model_chain(self, primary_override: str | None = None) -> list[str]:
        """Build ordered list of models to try: primary + fallbacks without duplicates."""
        primary = primary_override or self._model
        chain: list[str] = [primary]
        for model in self._fallback_models:
            if model not in chain:
                chain.append(model)
        return chain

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

        response = self._client.post(url, json=payload)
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
        response = self._client.post(url, json=payload, headers=self._openai_headers())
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
        response = self._client.post(url, json=payload)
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
        response = self._client.post(url, json=payload, headers=self._openai_headers())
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
