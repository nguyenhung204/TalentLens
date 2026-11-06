"""Central env-based configuration of the OpenAI LLM client.

Every LLM-related environment variable is read here (or by the lane sizing in
``lanes.py`` through the helpers below), so analyzers and services never call
``os.environ.get`` for model names themselves. The API key is deliberately NOT
part of :class:`LLMSettings`: it never appears in a repr, a log line or an
artifact. ``api_key_from_env`` is the only reader of ``OPENAI_API_KEY``.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Mapping

DEFAULT_BASE_URL = "https://api.openai.com/v1"
# Provisional defaults; the final per-role choice follows the quality matrix
# measured in job 003 (see quality-report.md).
DEFAULT_HEAVY_MODEL = "gpt-4.1"
DEFAULT_FAST_MODEL = "gpt-4.1-mini"
DEFAULT_HEAVY_FALLBACK_MODELS = ("gpt-4.1-mini", "gpt-4o-mini")
DEFAULT_FAST_FALLBACK_MODELS = ("gpt-4o-mini",)
DEFAULT_INTERVIEW_MODEL = "gpt-4o-mini"
DEFAULT_INTERVIEW_FALLBACK_MODELS: tuple[str, ...] = ()

ROLE_HEAVY = "heavy"
ROLE_FAST = "fast"
ROLE_INTERVIEW = "interview"
ROLES = (ROLE_HEAVY, ROLE_FAST, ROLE_INTERVIEW)

Environ = Mapping[str, str]


def env_str(name: str, default: str = "", environ: Environ | None = None) -> str:
    """Stripped value, or ``default`` when unset/blank."""
    return (environ if environ is not None else os.environ).get(name, "").strip() or default


def env_int(name: str, default: int, environ: Environ | None = None) -> int:
    raw = env_str(name, "", environ)
    try:
        value = int(raw) if raw else default
    except ValueError:
        return default
    return value if value > 0 else default


def env_float(name: str, default: float, environ: Environ | None = None) -> float:
    raw = env_str(name, "", environ)
    try:
        return float(raw) if raw else default
    except ValueError:
        return default


def env_list(
    name: str, default: tuple[str, ...], environ: Environ | None = None
) -> tuple[str, ...]:
    """Comma separated list; unset/blank -> ``default``."""
    raw = env_str(name, "", environ)
    if not raw:
        return default
    return tuple(item.strip() for item in raw.split(",") if item.strip())


def api_key_from_env(environ: Environ | None = None) -> str:
    """The one place that reads the provider key (never log the result)."""
    return env_str("OPENAI_API_KEY", "", environ)


DEFAULT_FALLBACK_BASE_URL = "https://api.anthropic.com"
# Provisional: Haiku for both roles (cheapest); Sonnet for heavy only if Haiku misses the quality gates.
DEFAULT_FALLBACK_HEAVY_MODEL = "claude-haiku-5-5"
DEFAULT_FALLBACK_FAST_MODEL = "claude-haiku-5-5"
FALLBACK_PROVIDER_ANTHROPIC = "anthropic"
_FALLBACK_OFF = ("", "none", "off", "false", "0", "disabled")


def fallback_api_key_from_env(environ: Environ | None = None) -> str:
    """Claude key: ``CLAUDE_API_KEY`` (alias ``ANTHROPIC_API_KEY``). Never log the result."""
    return env_str("CLAUDE_API_KEY", "", environ) or env_str("ANTHROPIC_API_KEY", "", environ)


@dataclass(frozen=True)
class FallbackSettings:
    """Optional standby provider used only when the OpenAI chain is exhausted."""

    provider: str = ""  # "" = disabled
    heavy_model: str = DEFAULT_FALLBACK_HEAVY_MODEL
    fast_model: str = DEFAULT_FALLBACK_FAST_MODEL
    base_url: str = DEFAULT_FALLBACK_BASE_URL
    effort: str = "low"

    @property
    def enabled(self) -> bool:
        return self.provider == FALLBACK_PROVIDER_ANTHROPIC


def load_fallback_settings(environ: Environ | None = None) -> FallbackSettings:
    """Resolve the fallback config. Disabled without a key (never an error)."""
    source = environ if environ is not None else os.environ
    if "LLM_FALLBACK_PROVIDER" in source:
        provider = source["LLM_FALLBACK_PROVIDER"].strip().lower()
        provider = "" if provider in _FALLBACK_OFF else provider
    else:
        provider = FALLBACK_PROVIDER_ANTHROPIC
    if provider != FALLBACK_PROVIDER_ANTHROPIC or not fallback_api_key_from_env(environ):
        provider = ""
    return FallbackSettings(
        provider=provider,
        heavy_model=env_str("LLM_FALLBACK_HEAVY_MODEL", DEFAULT_FALLBACK_HEAVY_MODEL, environ),
        fast_model=env_str("LLM_FALLBACK_FAST_MODEL", DEFAULT_FALLBACK_FAST_MODEL, environ),
        base_url=env_str("ANTHROPIC_BASE_URL", DEFAULT_FALLBACK_BASE_URL, environ).rstrip("/"),
        effort=env_str("LLM_FALLBACK_EFFORT", "low", environ).lower(),
    )


@dataclass(frozen=True)
class LLMSettings:
    """Model roles and endpoint resolved from the environment."""

    base_url: str = DEFAULT_BASE_URL
    heavy_model: str = DEFAULT_HEAVY_MODEL
    fast_model: str = DEFAULT_FAST_MODEL
    heavy_fallback_models: tuple[str, ...] = DEFAULT_HEAVY_FALLBACK_MODELS
    fast_fallback_models: tuple[str, ...] = DEFAULT_FAST_FALLBACK_MODELS
    interview_model: str = DEFAULT_INTERVIEW_MODEL
    interview_fallback_models: tuple[str, ...] = DEFAULT_INTERVIEW_FALLBACK_MODELS
    reasoning_effort: str = ""

    def model_for(self, role: str) -> str:
        return {
            ROLE_HEAVY: self.heavy_model,
            ROLE_FAST: self.fast_model,
            ROLE_INTERVIEW: self.interview_model,
        }[_check_role(role)]

    def fallbacks_for(self, role: str) -> list[str]:
        return list(
            {
                ROLE_HEAVY: self.heavy_fallback_models,
                ROLE_FAST: self.fast_fallback_models,
                ROLE_INTERVIEW: self.interview_fallback_models,
            }[_check_role(role)]
        )


def _check_role(role: str) -> str:
    if role not in ROLES:
        raise ValueError(f"Unknown LLM role {role!r}; expected one of {ROLES}")
    return role


def load_settings(environ: Environ | None = None) -> LLMSettings:
    """Resolve :class:`LLMSettings` from ``environ`` (defaults to ``os.environ``)."""
    return LLMSettings(
        base_url=env_str("OPENAI_BASE_URL", DEFAULT_BASE_URL, environ).rstrip("/"),
        heavy_model=env_str("LLM_HEAVY_MODEL", DEFAULT_HEAVY_MODEL, environ),
        fast_model=env_str("LLM_FAST_MODEL", DEFAULT_FAST_MODEL, environ),
        heavy_fallback_models=env_list(
            "LLM_HEAVY_FALLBACK_MODELS", DEFAULT_HEAVY_FALLBACK_MODELS, environ
        ),
        fast_fallback_models=env_list(
            "LLM_FAST_FALLBACK_MODELS", DEFAULT_FAST_FALLBACK_MODELS, environ
        ),
        interview_model=env_str("INTERVIEW_LLM_MODEL", DEFAULT_INTERVIEW_MODEL, environ),
        interview_fallback_models=env_list(
            "INTERVIEW_LLM_FALLBACK_MODELS", DEFAULT_INTERVIEW_FALLBACK_MODELS, environ
        ),
        reasoning_effort=env_str("LLM_REASONING_EFFORT", "", environ).lower(),
    )
