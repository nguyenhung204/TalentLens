"""Compatibility facade for :mod:`cv_analysis.llm_client`.

Historic import path (``from cv_analysis.groq_client import GroqLLMClient``)
used across CV analysis, interview and extraction code. The implementation
lives in the ``llm_client`` package, split by responsibility.
"""

from __future__ import annotations

from .llm_client import (
    LANE_BATCH,
    LANE_EVAL,
    LANE_LIVE,
    FailureClassification,
    GroqLLMClient,
    GroqLLMClientError,
    LLMCallBudget,
    ModelHealthRegistry,
    current_llm_budget,
    lane_registry,
    llm_call_budget,
    model_health_registry,
    remaining_llm_budget,
)

__all__ = [
    "LANE_BATCH",
    "LANE_EVAL",
    "LANE_LIVE",
    "FailureClassification",
    "GroqLLMClient",
    "GroqLLMClientError",
    "LLMCallBudget",
    "ModelHealthRegistry",
    "current_llm_budget",
    "lane_registry",
    "llm_call_budget",
    "model_health_registry",
    "remaining_llm_budget",
]
