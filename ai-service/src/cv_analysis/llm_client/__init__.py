"""OpenAI-compatible LLM client: model chain, provider fallback, budgets, lanes.

Split by responsibility:
  errors   — FailureClassification / GroqLLMClientError
  health   — per-model cooldown + availability registry
  budget   — caller deadline / liveness / lane (context-local)
  lanes    — bounded semaphores per (provider endpoint, lane)
  parsing  — defensive chat-completion response parsing
  classification — HTTP/transport failure -> FailureClassification
  attempts — per-attempt budget checks + lane slot
  chain_state — chain bookkeeping / exhausted error
  client   — GroqLLMClient (chain orchestration + transport)
  prompt_safety — delimiting untrusted text inside prompts
"""

from .budget import (
    LANE_BATCH,
    LANE_EVAL,
    LANE_LIVE,
    LLMCallBudget,
    current_llm_budget,
    llm_call_budget,
    remaining_llm_budget,
)
from .client import GroqLLMClient
from .errors import FailureClassification, GroqLLMClientError
from .health import ModelHealthRegistry, model_health_registry
from .lanes import LaneRegistry, LaneSpec, lane_registry, provider_endpoint_key
from .prompt_safety import UNTRUSTED_DATA_NOTICE, untrusted_block

__all__ = [
    "LANE_BATCH",
    "LANE_EVAL",
    "LANE_LIVE",
    "FailureClassification",
    "GroqLLMClient",
    "GroqLLMClientError",
    "LLMCallBudget",
    "LaneRegistry",
    "LaneSpec",
    "ModelHealthRegistry",
    "UNTRUSTED_DATA_NOTICE",
    "current_llm_budget",
    "lane_registry",
    "llm_call_budget",
    "model_health_registry",
    "provider_endpoint_key",
    "remaining_llm_budget",
    "untrusted_block",
]
