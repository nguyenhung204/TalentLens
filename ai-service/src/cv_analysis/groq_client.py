"""GroqLLMClient - Groq Cloud API client for CV analysis LLM inference.

Uses Groq's chat completions endpoint with JSON mode for fast,
structured output generation. Supports model fallback chain for
rate limit resilience and cost optimization.

Shared by CV analysis and the interview LLM service.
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

    # Groq free-tier production model fallback chain (ordered by preference).
    FREE_MODELS = [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "llama-3.1-8b-instant",
        "llama-3.3-70b-versatile",
        "qwen/qwen3-32b",
    ]

    # Retry next model on rate limit, missing model, or JSON-mode validation failure
    _FALLBACK_STATUS_CODES = frozenset({404, 429})
    _FALLBACK_ERROR_CODES = frozenset({"json_validate_failed", "model_not_found"})

    def __init__(
        self,
        api_key: str | None = None,
        model: str = "openai/gpt-oss-120b",
        base_url: str = "https://api.groq.com/openai/v1",
        timeout: float = 120.0,
        fallback_models: list[str] | None = None,
        use_json_response_format: bool = True,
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
        """
        self._api_key = api_key or os.environ.get("GROQ_API_KEY", "")
        self._model = model
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._fallback_models = (
            fallback_models if fallback_models is not None else self.FREE_MODELS
        )
        self._use_json_response_format = use_json_response_format

        # Build headers - only include Authorization if we have a valid API key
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
            f"has_api_key={bool(self._api_key)}"
        )

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        """Generate a JSON response using Groq chat completions with JSON mode.

        Tries the primary model first. On HTTP 429 (rate limited) or 404
        (model not found / no access), automatically falls back to the next
        model in the chain until all are exhausted.

        Args:
            system_prompt: System instructions for the LLM.
            user_prompt: User message / query content.
            temperature: Sampling temperature (0.0 to 1.0).
            model: Optional model override. If provided, uses this as the primary model.

        Returns:
            Parsed JSON response as a dictionary.

        Raises:
            GroqLLMClientError: If all models are exhausted or a non-retryable error occurs.
        """
        # Build the ordered list of models to try: primary first, then fallbacks
        models_to_try = self._build_model_chain(primary_override=model)

        last_status: int | None = None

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
                should_fallback = status in self._FALLBACK_STATUS_CODES
                if not should_fallback and status == 400:
                    try:
                        err_code = e.response.json().get("error", {}).get("code", "")
                    except Exception:
                        err_code = ""
                    should_fallback = err_code in self._FALLBACK_ERROR_CODES
                if should_fallback:
                    logger.warning(
                        f"HTTP {status} on model={model}, "
                        f"trying next ({models_to_try.index(model)+1}/{len(models_to_try)}): "
                        f"{e.response.text[:200]}"
                    )
                    last_status = status
                    continue
                # Other HTTP errors are not retryable via fallback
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
                # A model can occasionally violate JSON mode despite a valid
                # response. Try the next free model before failing the request.
                if "Failed to parse JSON" in str(e):
                    logger.warning(
                        "Invalid JSON from model=%s, trying next (%d/%d)",
                        model,
                        models_to_try.index(model) + 1,
                        len(models_to_try),
                    )
                    continue
                raise

        # All models exhausted due to rate limiting / unavailable models
        raise GroqLLMClientError(
            f"All models unavailable (last status={last_status}). Tried: {models_to_try}",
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
                should_fallback = status in self._FALLBACK_STATUS_CODES
                if should_fallback:
                    logger.warning(
                        "HTTP %s on tool-call model=%s, trying next: %s",
                        status,
                        use_model,
                        e.response.text[:200],
                    )
                    last_status = status
                    last_error = e
                    continue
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
                logger.warning(
                    "Tool-call failed on model=%s (%s), trying next",
                    use_model,
                    e,
                )
                continue

        raise GroqLLMClientError(
            f"All models unavailable for tool-call (last status={last_status}): {last_error}",
            model=models_to_try[-1] if models_to_try else "",
            status_code=last_status,
        )

    def _build_model_chain(self, primary_override: str | None = None) -> list[str]:
        """Build ordered list of models to try: primary + fallbacks without duplicates."""
        primary = primary_override or self._model
        chain: list[str] = [primary]
        for model in self._fallback_models:
            if model not in chain:
                chain.append(model)
        return chain

    def _call_chat_completions(
        self,
        model: str,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int = 4096,
    ) -> dict:
        """Call the Groq chat completions endpoint with JSON mode.

        Args:
            model: Model identifier to use.
            system_prompt: System message content.
            user_prompt: User message content.
            temperature: Sampling temperature.
            max_tokens: Maximum tokens in the response.

        Returns:
            Parsed JSON dictionary from the LLM response.

        Raises:
            httpx.HTTPStatusError: On non-2xx responses.
            httpx.TimeoutException: On timeout.
            GroqLLMClientError: On JSON parse failure.
        """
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
        message = response.json()["choices"][0]["message"]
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
        """Parse JSON from the LLM response content.

        Attempts direct JSON parse first. If that fails, tries to extract
        a JSON object from the content by finding the outermost braces.

        Args:
            content: Raw content string from the LLM response.
            model: Model name (for error reporting).

        Returns:
            Parsed dictionary.

        Raises:
            GroqLLMClientError: If JSON parsing fails after extraction attempt.
        """
        # Try direct parse
        try:
            return json.loads(content)
        except json.JSONDecodeError:
            pass

        # Try extracting JSON object from content
        start = content.find("{")
        end = content.rfind("}")
        if start != -1 and end != -1 and end > start:
            try:
                return json.loads(content[start : end + 1])
            except json.JSONDecodeError:
                pass

        raise GroqLLMClientError(
            f"Failed to parse JSON from Groq response (model={model}): {content[:200]}",
            model=model,
        )

    def close(self) -> None:
        """Close the underlying HTTP connection pool."""
        self._client.close()
