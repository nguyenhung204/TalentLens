"""Per-model request parameters for OpenAI chat completions.

Verified against the live API (job 003, spec 2.2):
  * ``max_completion_tokens`` is accepted by every model tried (gpt-4.1, 4o,
    5-mini, 5.x) while ``max_tokens`` is a 400 on the gpt-5 family, so it is
    sent unconditionally.
  * the reasoning families (``o<N>``, ``gpt-5*`` except ``gpt-5-chat*``) reject
    ``temperature`` != 1 and take ``reasoning_effort``: ``minimal`` on
    gpt-5 / -mini / -nano, ``none`` on gpt-5.N (N >= 1).
A 400 ``unsupported_parameter`` / ``unsupported_value`` for a model nobody
tested is learned at run time (:class:`ParamOverrides`) instead of failing the
whole lane.
"""

from __future__ import annotations

import re
import threading
from dataclasses import dataclass
from typing import Any

TOKENS_PARAM = "max_completion_tokens"
LEGACY_TOKENS_PARAM = "max_tokens"
ADAPTABLE_PARAMS = frozenset({"temperature", LEGACY_TOKENS_PARAM, TOKENS_PARAM, "reasoning_effort"})
DEFAULT_REASONING_HEADROOM = 2048
JSON_HINT = "\nRespond with a JSON object."

_O_FAMILY_RE = re.compile(r"^o\d")
_GPT5_RE = re.compile(r"^gpt-5(?:\.(\d+))?")
_NO_EFFORT_BUDGET = frozenset({"minimal", "none"})


def is_reasoning_model(model: str) -> bool:
    name = (model or "").strip().lower()
    if _O_FAMILY_RE.match(name):
        return True
    return bool(_GPT5_RE.match(name)) and not name.startswith("gpt-5-chat")


def default_reasoning_effort(model: str) -> str | None:
    """Cheapest effort the model accepts; None = do not send (unverified family)."""
    name = (model or "").strip().lower()
    match = _GPT5_RE.match(name)
    if not match or name.startswith("gpt-5-chat"):
        return None
    minor = match.group(1)
    return "none" if minor is not None and int(minor) >= 1 else "minimal"


@dataclass(frozen=True)
class ModelOverride:
    """What the API told us about one model (immutable snapshot)."""

    drop: frozenset[str] = frozenset()
    tokens_param: str = TOKENS_PARAM


class ParamOverrides:
    """Thread-safe, process-wide memory of parameters a model refused."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._by_model: dict[str, ModelOverride] = {}

    def get(self, model: str) -> ModelOverride:
        with self._lock:
            return self._by_model.get(model, ModelOverride())

    def record_unsupported(self, model: str, param: str) -> bool:
        """Remember that ``model`` refused ``param``; False when nothing changed."""
        if param not in ADAPTABLE_PARAMS:
            return False
        with self._lock:
            current = self._by_model.get(model, ModelOverride())
            if param in (TOKENS_PARAM, LEGACY_TOKENS_PARAM):
                wanted = LEGACY_TOKENS_PARAM if param == TOKENS_PARAM else TOKENS_PARAM
                if current.tokens_param == wanted:
                    return False
                updated = ModelOverride(current.drop, wanted)
            else:
                if param in current.drop:
                    return False
                updated = ModelOverride(current.drop | {param}, current.tokens_param)
            self._by_model[model] = updated
            return True

    def reset(self) -> None:
        with self._lock:
            self._by_model.clear()


param_overrides = ParamOverrides()


def build_params(
    model: str,
    *,
    temperature: float,
    max_tokens: int,
    overrides: ModelOverride | None = None,
    reasoning_effort: str = "",
    reasoning_headroom: int = DEFAULT_REASONING_HEADROOM,
) -> dict[str, Any]:
    """Sampling / budget parameters for ``model`` (never touches messages)."""
    override = overrides or ModelOverride()
    params: dict[str, Any] = {}
    budget = max_tokens
    if is_reasoning_model(model):
        effort = (reasoning_effort or "").strip().lower() or default_reasoning_effort(model)
        if effort and "reasoning_effort" not in override.drop:
            params["reasoning_effort"] = effort
        # Reasoning tokens are billed against the completion budget: leave
        # room unless the effort sent keeps them (almost) at zero.
        if params.get("reasoning_effort") not in _NO_EFFORT_BUDGET:
            budget += max(int(reasoning_headroom), 0)
    elif "temperature" not in override.drop:
        params["temperature"] = temperature
    params[override.tokens_param] = budget
    return params


def ensure_json_word(system_prompt: str, user_prompt: str) -> str:
    """OpenAI rejects ``json_object`` unless a message mentions "json"."""
    if "json" in system_prompt.lower() or "json" in user_prompt.lower():
        return system_prompt
    return f"{system_prompt}{JSON_HINT}"
