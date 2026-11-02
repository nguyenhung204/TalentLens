"""Duplicate-question overlap detection (lexical/trigram Jaccard)."""

from __future__ import annotations

import os
from typing import Any, Sequence

from .text import _WORD_RE, _tokens
from .trimming import _as_turns

DEFAULT_OVERLAP_THRESHOLD = 0.42


def _trigrams(text: str) -> set[str]:
    toks = [m.group(0).lower() for m in _WORD_RE.finditer(text or "") if len(m.group(0)) > 1]
    if len(toks) < 3:
        return set(toks)
    return {" ".join(toks[i : i + 3]) for i in range(len(toks) - 2)}


def overlap_score(a: str, b: str) -> float:
    """Lexical/trigram Jaccard-style overlap in [0, 1]."""
    ta, tb = _tokens(a), _tokens(b)
    if not ta or not tb:
        return 0.0
    token_j = len(ta & tb) / len(ta | tb)
    ga, gb = _trigrams(a), _trigrams(b)
    if ga and gb:
        tri_j = len(ga & gb) / len(ga | gb)
        return 0.55 * token_j + 0.45 * tri_j
    return token_j


def question_overlap_against_history(
    question_text: str,
    *,
    recent_turns: Sequence[Any],
    compressed_summary: str = "",
) -> float:
    """Max overlap of a candidate question vs interviewer turns + summary."""
    q = (question_text or "").strip()
    if not q:
        return 0.0
    scores: list[float] = []
    if compressed_summary.strip():
        scores.append(overlap_score(q, compressed_summary))
    for turn in _as_turns(recent_turns):
        if turn.role in ("assistant", "interviewer", "ai", "system"):
            scores.append(overlap_score(q, turn.text))
    return max(scores) if scores else 0.0


def is_duplicate_question(
    question_text: str,
    *,
    recent_turns: Sequence[Any],
    compressed_summary: str = "",
    threshold: float | None = None,
) -> bool:
    if threshold is None:
        try:
            threshold = float(os.getenv("DUPLICATE_QUESTION_OVERLAP_THRESHOLD", str(DEFAULT_OVERLAP_THRESHOLD)))
        except ValueError:
            threshold = DEFAULT_OVERLAP_THRESHOLD
    return question_overlap_against_history(
        question_text,
        recent_turns=recent_turns,
        compressed_summary=compressed_summary,
    ) >= threshold
