"""Spoken-text clamp and single-question enforcement."""

from __future__ import annotations

import re
from typing import Sequence

from .grounding import scrub_ungrounded_proper_nouns

DEFAULT_MAX_SPOKEN_WORDS = 30


_SENTENCE_END = re.compile(r"(?<=[.!?…。？！])\s+")


def clamp_spoken_text(text: str, max_words: int = DEFAULT_MAX_SPOKEN_WORDS) -> str:
    """Clamp to <= max_words preferring sentence boundaries (VI/EN)."""
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if not cleaned:
        return cleaned
    words = cleaned.split()
    if len(words) <= max_words:
        return cleaned

    # Prefer longest prefix that ends on sentence boundary under max_words
    sentences = _SENTENCE_END.split(cleaned)
    built: list[str] = []
    count = 0
    for sent in sentences:
        s = sent.strip()
        if not s:
            continue
        sw = s.split()
        if count + len(sw) <= max_words:
            built.append(s)
            count += len(sw)
        else:
            break
    if built:
        return " ".join(built)

    # Single long sentence: hard trim at word boundary
    trimmed = " ".join(words[:max_words]).rstrip(" ,;")
    return trimmed + "…"


def enforce_single_question(text: str) -> str:
    """Keep the first question; preserve an early '?' inside a quoted candidate line.

    Double-barreled turns stop after the first question. A quoted candidate
    question is treated as an acknowledgement before the proctor's question.
    Fullwidth `？` / `！` are normalized to ASCII before counting.
    """
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if not cleaned:
        return cleaned
    cleaned = cleaned.replace("？", "?").replace("！", "!")
    if cleaned.count("?") < 2:
        return cleaned

    first = cleaned.find("?")

    lead = cleaned[:first]
    quoted = bool(re.search(r"(?:'[^']*|“[^”]*|‘[^’]*|«[^»]*)$", lead))
    # An echoed question inside an open quote is an acknowledgement.
    if quoted:
        return cleaned[: cleaned.rfind("?") + 1].strip()
    # Drop any additional questions after the first complete question.
    return cleaned[: first + 1].strip()


def prepare_spoken_turn(
    text: str,
    *,
    allowlist_sources: Sequence[str],
    language: str = "en",
    max_words: int = DEFAULT_MAX_SPOKEN_WORDS,
    answer_text: str = "",
) -> str:
    """clamp → noun scrub → single-question truncate."""
    spoken = clamp_spoken_text(text, max_words=max_words)
    spoken = scrub_ungrounded_proper_nouns(
        spoken,
        allowlist_sources=allowlist_sources,
        language=language,
        answer_text=answer_text,
    )
    return enforce_single_question(spoken)
