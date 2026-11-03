"""Shared tokenizer regexes for context-budget helpers."""

from __future__ import annotations

import re


_WORD_RE = re.compile(r"[A-Za-z0-9À-ỹ_#+./-]+", re.UNICODE)


def _tokens(text: str) -> set[str]:
    return {m.group(0).lower() for m in _WORD_RE.finditer(text or "") if len(m.group(0)) > 1}
