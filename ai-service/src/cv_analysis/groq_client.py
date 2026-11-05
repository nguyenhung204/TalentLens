"""Temporary compatibility bridge (job 003): removed together with its last users in P5.

Re-exports the old names so packages that have not moved to
:mod:`cv_analysis.llm_client` yet keep working. ``GroqLLMClient`` keeps its
historic defaults (Groq endpoint/models/env key) and ignores the retired
``openai_*`` provider-fallback arguments.
"""

from __future__ import annotations

import os
from typing import Any

from .llm_client import (
    LANE_BATCH,
    LANE_EVAL,
    LANE_LIVE,
    FailureClassification,
    LLMCallBudget,
    LLMClientError,
    ModelHealthRegistry,
    OpenAIChatClient,
    current_llm_budget,
    lane_registry,
    llm_call_budget,
    model_health_registry,
    remaining_llm_budget,
)

GroqLLMClientError = LLMClientError


class GroqLLMClient(OpenAIChatClient):
    """Legacy constructor on top of the single OpenAI client."""

    FREE_MODELS = [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "qwen/qwen3.6-27b",
    ]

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
        del openai_api_key, openai_base_url, openai_model  # provider fallback retired
        super().__init__(
            api_key=api_key or os.environ.get("GROQ_API_KEY", ""),
            model=model,
            base_url=base_url,
            timeout=timeout,
            fallback_models=(
                list(fallback_models) if fallback_models is not None else list(self.FREE_MODELS)
            ),
            use_json_response_format=use_json_response_format,
            health_registry=health_registry,
        )


def translate_legacy_create_kwargs(legacy: dict[str, Any]) -> dict[str, Any]:
    """Map the retired ``groq_*`` kwargs of ``create_llm_client`` to the new names."""
    mapping = {
        "groq_api_key": "api_key",
        "groq_model": "model",
        "groq_base_url": "base_url",
        "groq_fallback_models": "fallback_models",
    }
    unknown = set(legacy) - set(mapping)
    if unknown:
        raise TypeError(f"create_llm_client() got unexpected keyword arguments: {sorted(unknown)}")
    return {mapping[k]: v for k, v in legacy.items() if v is not None}


def _register() -> None:
    from . import llm_provider

    llm_provider.register_legacy_kwargs_adapter(translate_legacy_create_kwargs)


_register()

__all__ = [
    "LANE_BATCH",
    "LANE_EVAL",
    "LANE_LIVE",
    "FailureClassification",
    "GroqLLMClient",
    "GroqLLMClientError",
    "LLMCallBudget",
    "LLMClientError",
    "ModelHealthRegistry",
    "OpenAIChatClient",
    "current_llm_budget",
    "lane_registry",
    "llm_call_budget",
    "model_health_registry",
    "remaining_llm_budget",
]
