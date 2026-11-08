"""OpenAI LLM client: model chain, param adaptation, budgets, lanes.

Split by responsibility:
  errors   — FailureClassification / LLMClientError
  health   — per-model cooldown + availability registry
  budget   — caller deadline / liveness / lane (context-local)
  lanes    — bounded semaphores per (provider endpoint, lane)
  parsing  — defensive chat-completion response parsing
  classification — HTTP/transport failure -> FailureClassification
  attempts — per-attempt budget checks + lane slot
  chain_state — chain bookkeeping / exhausted error
  settings — env configuration (models per role, base URL, lane helpers)
  request_params — per-model-family parameters + ParamOverrides
  anthropic_chat — Claude Messages adapter (standby provider only)
  fallback — hand-over rules OpenAI chain exhausted -> Claude
  client   — OpenAIChatClient (chain orchestration + transport)
  prompt_safety — delimiting untrusted text inside prompts
  usage_ledger — per-call cost estimate + per-scope usage summary
"""

from .anthropic_chat import AnthropicChatClient
from .budget import (
    LANE_BATCH,
    LANE_EVAL,
    LANE_LIVE,
    LLMCallBudget,
    current_llm_budget,
    llm_call_budget,
    remaining_llm_budget,
)
from .client import OpenAIChatClient
from .errors import FailureClassification, LLMClientError
from .fallback import fallback_enabled
from .health import ModelHealthRegistry, model_health_registry
from .lanes import LaneRegistry, LaneSpec, lane_registry, provider_endpoint_key
from .prompt_safety import UNTRUSTED_DATA_NOTICE, untrusted_block
from .request_params import ParamOverrides, param_overrides
from .settings import LLMSettings, load_settings
from .usage_ledger import (
    estimate_cost_usd,
    llm_usage_scope,
    reset_usage_totals,
    usage_totals,
)

__all__ = [
    "AnthropicChatClient",
    "LANE_BATCH",
    "LANE_EVAL",
    "LANE_LIVE",
    "FailureClassification",
    "LLMClientError",
    "LLMSettings",
    "OpenAIChatClient",
    "ParamOverrides",
    "LLMCallBudget",
    "LaneRegistry",
    "LaneSpec",
    "ModelHealthRegistry",
    "UNTRUSTED_DATA_NOTICE",
    "current_llm_budget",
    "estimate_cost_usd",
    "fallback_enabled",
    "lane_registry",
    "load_settings",
    "llm_call_budget",
    "llm_usage_scope",
    "model_health_registry",
    "param_overrides",
    "provider_endpoint_key",
    "remaining_llm_budget",
    "reset_usage_totals",
    "untrusted_block",
    "usage_totals",
]
