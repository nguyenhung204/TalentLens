"""Report translation boundary: validation, prompts, provider call and parsing."""

from __future__ import annotations

from typing import Any, Protocol

from . import prompts

MAX_TEXTS = 200
MAX_TOTAL_CHARS = 60_000


class TranslationUnavailable(RuntimeError):
    """The provider failed or returned something unusable."""


class _Provider(Protocol):
    fast_model: str | None

    def generate_json(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        model: str | None,
        max_tokens: int,
    ) -> Any: ...


class ReportTranslator:
    """One-to-one translation over the project LLM client (cheap model)."""

    def __init__(self, provider: _Provider | None) -> None:
        self._provider = provider

    def translate(self, texts: list[str], language: str) -> list[str]:
        if language not in prompts.LANGUAGE_NAMES:
            raise ValueError("target_language must be en or vi")
        if len(texts) > MAX_TEXTS or sum(len(t) for t in texts) > MAX_TOTAL_CHARS:
            raise ValueError("too much text to translate")
        if not texts:
            return []
        if self._provider is None:
            raise TranslationUnavailable("no LLM provider configured")
        try:
            payload = self._provider.generate_json(
                system_prompt=prompts.system_prompt(language),
                user_prompt=prompts.user_prompt(texts),
                temperature=0.0,
                model=getattr(self._provider, "fast_model", None),
                max_tokens=4096,
            )
        except Exception as exc:  # noqa: BLE001
            raise TranslationUnavailable(str(exc)) from exc
        out = payload.get("texts") if isinstance(payload, dict) else None
        if (
            not isinstance(out, list)
            or len(out) != len(texts)
            or not all(isinstance(t, str) for t in out)
        ):
            raise TranslationUnavailable("malformed translation payload")
        return out
