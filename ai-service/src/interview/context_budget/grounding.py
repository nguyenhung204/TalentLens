"""Scrub proper nouns not grounded in CV/JD/question text."""

from __future__ import annotations

import re
from typing import Sequence

from .text import _WORD_RE

_PROPER_NOUN_RE = re.compile(
    r"\b(?:[A-ZÀ-Ỹ][\wÀ-ỹ']*"
    r"(?:\s+(?:(?:of|and|the|de|da|van|von)\s+)?[A-ZÀ-Ỹ][\wÀ-ỹ']*)+)\b"
)
_GENERIC_PROBE_EN = "Could you tell me a bit more about that?"
_GENERIC_PROBE_VI = "Bạn có thể chia sẻ thêm một chút được không?"
_COMMON_SPOKEN_ALLOW = frozenset(
    {
        "what",
        "why",
        "how",
        "when",
        "where",
        "which",
        "could",
        "would",
        "please",
        "tell",
        "about",
        "yourself",
        "your",
        "studies",
        "study",
        "university",
        "college",
        "software",
        "engineering",
        "application",
        "applications",
        "project",
        "projects",
        "experience",
        "career",
        "role",
        "team",
        "company",
        "talentlens",
        "proctor",
    }
)


def _allowlist_tokens(*blobs: str) -> set[str]:
    tokens: set[str] = set()
    for blob in blobs:
        for m in _WORD_RE.finditer(blob or ""):
            t = m.group(0).casefold()
            if len(t) > 1:
                tokens.add(t)
        # Also keep multi-word phrases lowercased for substring checks
        folded = re.sub(r"\s+", " ", (blob or "").strip()).casefold()
        if folded:
            tokens.add(folded)
    return tokens


def _noun_is_allowlisted(span_fold: str, allow: set[str]) -> bool:
    if span_fold in allow:
        return True
    parts = [p for p in span_fold.split() if len(p) > 1]
    if parts and all(p in allow for p in parts):
        return True
    return any(span_fold in a or a in span_fold for a in allow if " " in a)


def scrub_ungrounded_proper_nouns(
    spoken: str,
    *,
    allowlist_sources: Sequence[str],
    language: str = "en",
    answer_text: str = "",
) -> str:
    """Rewrite clarify text that invents org/school names not in CV/JD/question.

    Multi-word TitleCase spans outside the allowlist trigger a generic probe.
    Single CapWords echoed from the candidate answer are kept (tech tokens
    like Redis/NestJS are valid follow-up anchors even when absent from CV).
    """
    cleaned = re.sub(r"\s+", " ", (spoken or "").strip())
    if not cleaned:
        return cleaned

    allow = _allowlist_tokens(*allowlist_sources)
    allow.update(_COMMON_SPOKEN_ALLOW)
    probe = _GENERIC_PROBE_VI if language == "vi" else _GENERIC_PROBE_EN

    for span in _PROPER_NOUN_RE.findall(cleaned):
        if not _noun_is_allowlisted(span.casefold(), allow):
            return probe

    # answer_text is retained for call-site compatibility / future allowlist
    # hydration; single CapWord echo scrub was removed (false-positive on tech).
    _ = answer_text

    return cleaned
