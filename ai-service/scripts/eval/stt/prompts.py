"""Prompt variants P0-P3 for the F6 experiment (harness-side reference).

The runner monkeypatches ``build_initial_prompt`` with these so candidates can be
measured without touching ``ai-service/src``. The winner is ported to
``audio.transcription.config.build_initial_prompt`` (F6) with the same logic.
"""

from __future__ import annotations

import re
from typing import Sequence

TECH_WHITELIST = frozenset({"AI", "UI", "UX", "QA", "CI", "CD", "DB", "OS", "JS", "TS", "Go"})

SPOKEN_TERMS = (
    "debug", "deploy", "fix bug", "important", "frontend", "backend", "fullstack",
    "database", "API", "cache", "server", "log", "test case", "unit test", "merge",
    "commit", "refactor", "framework", "component", "production",
)


def clean_hotwords(hotwords: Sequence[str] | None) -> list[str]:
    """Drop <=2-char junk ("PV", "CV") unless whitelisted, and >=3-word entity names."""
    out: list[str] = []
    seen: set[str] = set()
    for raw in hotwords or []:
        w = re.sub(r"\s+", " ", str(raw or "").strip())
        if not w:
            continue
        if len(w.replace(" ", "")) <= 2 and w not in TECH_WHITELIST:
            continue
        if len(w.split()) >= 3:
            continue
        key = w.casefold()
        if key not in seen:
            seen.add(key)
            out.append(w)
    return out




def build_p1(language, hotwords) -> str:
    words = clean_hotwords(hotwords)
    return f"{', '.join(words)}." if words else ""


def build_p2(language, hotwords) -> str:
    words = clean_hotwords(hotwords)
    seen = {w.casefold() for w in words}
    for t in SPOKEN_TERMS:
        if t.casefold() not in seen:
            words.append(t)
    return f"{', '.join(words)}."


def build_p3(language, hotwords) -> str:
    return ""


_orig_build = None


def resolve(name: str, original):
    """Return the replacement ``build_initial_prompt`` for variant ``name``."""
    global _orig_build
    _orig_build = original
    return {"p0": original, "p1": build_p1, "p2": build_p2, "p3": build_p3}[name]
