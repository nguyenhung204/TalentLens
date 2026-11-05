"""LLM provider factory (OpenAI | local fine-tuned).

Hybrid architecture:
  - RAG (ATSKnowledgeStore) supplies dynamic knowledge context in prompts
  - This module selects the generation backend:
      LLM_PROVIDER=openai    → OpenAI chat completions (default)
      LLM_PROVIDER=local_ft  → OpenAI-compatible local endpoint (vLLM/TGI/Ollama)

Both backends expose generate_json(...) with the same signature so analyzers
can keep using a single client type.
"""

from __future__ import annotations

import json
import logging
import os
from typing import Any, Callable, Protocol, runtime_checkable

import httpx

from .llm_client import LLMClientError, OpenAIChatClient
from .llm_client.settings import ROLE_HEAVY, load_settings

logger = logging.getLogger(__name__)


@runtime_checkable
class LLMClient(Protocol):
    """Shared surface used by CV analysis analyzers/agents."""

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        ...


class LocalFTClient:
    """OpenAI-compatible client for a locally hosted fine-tuned model.

    Talks to vLLM / TGI / Ollama OpenAI shim at LOCAL_FT_BASE_URL.
    """

    def __init__(
        self,
        base_url: str | None = None,
        model: str | None = None,
        api_key: str | None = None,
        timeout: float = 120.0,
    ) -> None:
        self._base_url = (
            base_url or os.environ.get("LOCAL_FT_BASE_URL", "http://127.0.0.1:8000/v1")
        ).rstrip("/")
        self._model = model or os.environ.get("LOCAL_FT_MODEL", "cv-evaluator-lora")
        self._api_key = api_key or os.environ.get("LOCAL_FT_API_KEY", "EMPTY")
        self._timeout = timeout
        self._client = httpx.Client(
            timeout=httpx.Timeout(self._timeout, connect=10.0),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self._api_key}",
            },
        )
        logger.info(
            "LocalFTClient initialized: model=%s base_url=%s",
            self._model,
            self._base_url,
        )

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        use_model = model or self._model
        url = f"{self._base_url}/chat/completions"
        payload: dict[str, Any] = {
            "model": use_model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_object"},
        }
        try:
            response = self._client.post(url, json=payload)
            response.raise_for_status()
        except httpx.HTTPStatusError as e:
            raise LLMClientError(
                f"Local FT API error: {e.response.status_code} - {e.response.text}",
                model=use_model,
                status_code=e.response.status_code,
            ) from e
        except httpx.TimeoutException as e:
            raise LLMClientError(
                f"Local FT timeout after {self._timeout}s on model={use_model}",
                model=use_model,
            ) from e
        except httpx.ConnectError as e:
            raise LLMClientError(
                f"Local FT connection failed for model={use_model}: {e}",
                model=use_model,
            ) from e

        content = response.json()["choices"][0]["message"]["content"]
        return self._parse_json(content, use_model)

    @staticmethod
    def _parse_json(content: str, model: str) -> dict:
        try:
            return json.loads(content)
        except json.JSONDecodeError:
            start = content.find("{")
            end = content.rfind("}")
            if start != -1 and end != -1 and end > start:
                try:
                    return json.loads(content[start : end + 1])
                except json.JSONDecodeError:
                    pass
        raise LLMClientError(
            f"Failed to parse JSON from local FT response (model={model}): {content[:200]}",
            model=model,
        )


_LEGACY_KWARGS_ADAPTER: Callable[[dict[str, Any]], dict[str, Any]] | None = None


def register_legacy_kwargs_adapter(adapter: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
    """Temporary hook (job 003 bridge): translate retired kwargs of create_llm_client."""
    global _LEGACY_KWARGS_ADAPTER
    _LEGACY_KWARGS_ADAPTER = adapter


def create_llm_client(
    provider: str | None = None,
    *,
    role: str = ROLE_HEAVY,
    api_key: str | None = None,
    model: str | None = None,
    base_url: str | None = None,
    fallback_models: list[str] | None = None,
    use_json_response_format: bool = True,
    timeout: float = 120.0,
    local_ft_base_url: str | None = None,
    local_ft_model: str | None = None,
    **legacy: Any,
) -> LLMClient:
    """Factory: OpenAIChatClient (role heavy|fast|interview) or LocalFTClient.

    Unset model / fallbacks / base URL come from ``llm_client.settings``
    (``LLM_HEAVY_MODEL`` ... ``INTERVIEW_LLM_MODEL``); the client also exposes
    ``fast_model`` for callers that need to force the cheap model.
    """
    if legacy:
        if _LEGACY_KWARGS_ADAPTER is None:
            raise TypeError(
                f"create_llm_client() got unexpected keyword arguments: {sorted(legacy)}"
            )
        translated = _LEGACY_KWARGS_ADAPTER(legacy)
        api_key = translated.get("api_key", api_key)
        model = translated.get("model", model)
        base_url = translated.get("base_url", base_url)
        fallback_models = translated.get("fallback_models", fallback_models)
    name = (provider or os.environ.get("LLM_PROVIDER", "openai")).strip().lower()
    if name in ("local_ft", "local", "ft", "finetuned"):
        return LocalFTClient(
            base_url=local_ft_base_url,
            model=local_ft_model,
            timeout=timeout,
        )
    if name not in ("openai", ""):
        logger.warning("Unknown LLM_PROVIDER=%s - using openai", name)

    settings = load_settings()
    return OpenAIChatClient(
        api_key=api_key,
        model=model or settings.model_for(role),
        base_url=base_url or settings.base_url,
        timeout=timeout,
        fallback_models=(
            fallback_models if fallback_models is not None else settings.fallbacks_for(role)
        ),
        use_json_response_format=use_json_response_format,
        fast_model=settings.fast_model,
    )
