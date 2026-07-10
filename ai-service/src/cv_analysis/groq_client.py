"""GroqLLMClient - Groq Cloud API client for CV analysis LLM inference.

Uses Groq's chat completions endpoint with JSON mode for fast,
structured output generation. Supports model fallback chain for
rate limit resilience and cost optimization.

Separate from the existing LLMService (Ollama) used by interview flow.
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

    # Free-tier model fallback chain (ordered by preference)
    FREE_MODELS = [
        "meta-llama/llama-4-scout-17b-16e-instruct",
        "qwen/qwen3-32b",
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "llama-3.1-8b-instant",
    ]

    def __init__(
        self,
        api_key: str | None = None,
        model: str = "meta-llama/llama-4-scout-17b-16e-instruct",
        base_url: str = "https://api.groq.com/openai/v1",
        timeout: float = 120.0,
        fallback_models: list[str] | None = None,
    ) -> None:
        """Initialize the Groq LLM client.

        Args:
            api_key: Groq API key. Falls back to GROQ_API_KEY env var if not provided.
            model: Primary model to use for inference.
            base_url: Base URL for the Groq API.
            timeout: Request timeout in seconds.
            fallback_models: Ordered list of fallback models for rate limit resilience.
                Defaults to FREE_MODELS if not provided.
        """
        self._api_key = api_key or os.environ.get("GROQ_API_KEY", "")
        self._model = model
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._fallback_models = fallback_models if fallback_models is not None else self.FREE_MODELS

        self._client = httpx.Client(
            timeout=httpx.Timeout(self._timeout, connect=10.0),
            headers={
                "Authorization": f"Bearer {self._api_key}",
                "Content-Type": "application/json",
            },
        )

        logger.info(
            f"GroqLLMClient initialized: model={self._model}, "
            f"base_url={self._base_url}, "
            f"fallback_chain_size={len(self._fallback_models)}"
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

        Tries the primary model first. On HTTP 429 (rate limited), automatically
        falls back to the next model in the fallback chain until all are exhausted.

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

        last_error: Exception | None = None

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
                if e.response.status_code == 429:
                    logger.warning(
                        f"Rate limited (429) on model={model}, "
                        f"trying next ({models_to_try.index(model)+1}/{len(models_to_try)})"
                    )
                    last_error = e
                    continue
                # Non-rate-limit HTTP errors are not retryable via fallback
                raise GroqLLMClientError(
                    f"Groq API error: {e.response.status_code} - {e.response.text}",
                    model=model,
                    status_code=e.response.status_code,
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

        # All models exhausted due to rate limiting
        raise GroqLLMClientError(
            f"All models rate limited (429). Tried: {models_to_try}",
            model=models_to_try[-1] if models_to_try else "",
            status_code=429,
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
            "response_format": {"type": "json_object"},
        }

        logger.debug(f"Calling Groq API: model={model}, url={url}")

        response = self._client.post(url, json=payload)
        response.raise_for_status()

        response_data = response.json()
        content = response_data["choices"][0]["message"]["content"]

        logger.debug(f"Groq API success: model={model}")
        return self._parse_json_content(content, model)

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
