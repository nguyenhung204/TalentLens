"""Minimal skill lookup interface for consumers (JD match enrichment, etc.)."""

from __future__ import annotations

from typing import Protocol, runtime_checkable


@runtime_checkable
class SkillLookup(Protocol):
    """Single source of truth for skill search terms (canonical + synonyms).

    Implementations must not invent synonyms outside the skill graph.
    Related / parent / child edges are implication knowledge — not search needles.
    """

    def search_terms(self, skill_name: str) -> list[str]:
        """Return lowercase needles to search in CV/JD text for *skill_name*."""
        ...

    def normalize(self, raw_skill: str) -> str | None:
        """Return canonical skill id, or None if unknown to the graph."""
        ...
