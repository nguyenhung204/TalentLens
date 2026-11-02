"""Rubric -> short expected-concept list (no LLM, hot-path safe)."""

from __future__ import annotations

import re

_COMMA_OUTSIDE_PARENS = re.compile(r",\s*(?![^()]*\))")
_BULLET_PREFIX = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+")
_MD_EMPHASIS = re.compile(r"[*_`]{1,3}")
_PAREN_ALIAS = re.compile(r"^(?P<main>.+?)\s*\((?P<alias>[^()]{2,24})\)\s*$")
_CONCEPT_STOP = frozenset(
    {
        "and",
        "or",
        "e.g",
        "e.g.",
        "eg",
        "ví",
        "dụ",
        "ví dụ",
        "vd",
        "v.d",
        "v.d.",
        "như",
        "the",
        "a",
        "an",
        "of",
        "to",
        "for",
        "with",
        "dùng",
        "dung",
        "sử",
        "dụng",
    }
)


def extract_expected_concepts(
    expected_answer: str,
    *,
    max_concepts: int = 8,
) -> list[str]:
    """Phrase-first rubric → short concept list (no LLM, hot-path safe)."""
    raw = (expected_answer or "").strip()
    if not raw:
        return []

    text = _MD_EMPHASIS.sub("", raw)
    text = text.replace("\r\n", "\n").replace("\r", "\n")

    lines = [ln.strip() for ln in text.split("\n") if ln.strip()]
    blocks: list[str] = []
    for line in lines:
        blocks.append(_BULLET_PREFIX.sub("", line).strip())
    if not blocks:
        blocks = [text]

    out: list[str] = []
    seen: set[str] = set()

    def push(concept: str) -> None:
        nonlocal out
        if len(out) >= max_concepts:
            return
        c = re.sub(r"\s+", " ", (concept or "").strip(" \t.-;:"))
        if len(c) < 2 or len(c) > 40:
            return
        if re.fullmatch(r"[\W_]+", c):
            return
        key = c.casefold()
        if key in seen or key in _CONCEPT_STOP:
            return
        # Drop single glue tokens
        if len(c.split()) == 1 and key.rstrip(".") in _CONCEPT_STOP:
            return
        seen.add(key)
        out.append(c)

    for block in blocks:
        # First split on ; and |
        semi_parts: list[str] = []
        for part in re.split(r"[;|]", block):
            part = part.strip()
            if part:
                semi_parts.append(part)
        if not semi_parts:
            continue
        for part in semi_parts:
            for segment in _COMMA_OUTSIDE_PARENS.split(part):
                segment = segment.strip()
                if not segment:
                    continue
                m = _PAREN_ALIAS.match(segment)
                if m:
                    push(m.group("main"))
                    push(m.group("alias"))
                else:
                    # Strip trailing paren content if complex, keep outer phrase
                    stripped = re.sub(r"\s*\([^()]*\)\s*", " ", segment).strip()
                    push(stripped if stripped else segment)
                if len(out) >= max_concepts:
                    return out

    return out
