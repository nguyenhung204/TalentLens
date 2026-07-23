"""LLM provider factory for CV analysis (Groq | local fine-tuned).

Hybrid architecture:
  - RAG (ATSKnowledgeStore) supplies dynamic knowledge context in prompts
  - This module selects the generation backend:
      LLM_PROVIDER=groq      → Groq cloud (default)
      LLM_PROVIDER=local_ft  → OpenAI-compatible local endpoint (vLLM/TGI/Ollama)

Both backends expose generate_json(...) with the same signature so analyzers
can keep using a single client type.
"""

from __future__ import annotations

import json
import logging
import os
from typing import Any, Protocol, runtime_checkable

import httpx

from .groq_client import GroqLLMClient, GroqLLMClientError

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
            raise GroqLLMClientError(
                f"Local FT API error: {e.response.status_code} - {e.response.text}",
                model=use_model,
                status_code=e.response.status_code,
            ) from e
        except httpx.TimeoutException as e:
            raise GroqLLMClientError(
                f"Local FT timeout after {self._timeout}s on model={use_model}",
                model=use_model,
            ) from e
        except httpx.ConnectError as e:
            raise GroqLLMClientError(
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
        raise GroqLLMClientError(
            f"Failed to parse JSON from local FT response (model={model}): {content[:200]}",
            model=model,
        )


def create_llm_client(
    provider: str | None = None,
    *,
    groq_api_key: str | None = None,
    groq_model: str | None = None,
    groq_base_url: str | None = None,
    groq_fallback_models: list[str] | None = None,
    timeout: float = 120.0,
    local_ft_base_url: str | None = None,
    local_ft_model: str | None = None,
) -> LLMClient:
    """Factory: return GroqLLMClient or LocalFTClient based on LLM_PROVIDER."""
    name = (provider or os.environ.get("LLM_PROVIDER", "groq")).strip().lower()
    if name in ("local_ft", "local", "ft", "finetuned"):
        return LocalFTClient(
            base_url=local_ft_base_url,
            model=local_ft_model,
            timeout=timeout,
        )
    if name not in ("groq", ""):
        logger.warning("Unknown LLM_PROVIDER=%s — falling back to groq", name)

    kwargs: dict[str, Any] = {"timeout": timeout}
    if groq_api_key is not None:
        kwargs["api_key"] = groq_api_key
    if groq_model is not None:
        kwargs["model"] = groq_model
    if groq_base_url is not None:
        kwargs["base_url"] = groq_base_url
    if groq_fallback_models is not None:
        kwargs["fallback_models"] = groq_fallback_models
    return GroqLLMClient(**kwargs)
