"""Skill label matching helpers (needles, canonical ids, overlap)."""

from __future__ import annotations

import re

from .lookup import _active_skill_lookup


def _skill_needles(skill_name: str) -> list[str]:
    """Search needles from Skill Graph (SSOT) — no local alias table."""
    return _active_skill_lookup().search_terms(skill_name)


def _needle_regex(needle: str) -> re.Pattern[str]:
    """Whole-token match so short aliases never hit company-name substrings."""
    return re.compile(rf"(?<![a-z0-9]){re.escape(needle)}(?![a-z0-9])")


def _entry_matches(lower: str, needles: list[str]) -> bool:
    """True only when a skill alias appears as a whole token in *this* string."""
    for n in needles:
        if not n:
            continue
        if _needle_regex(n).search(lower):
            return True
    return False


def _first_needle_index(lower: str, needles: list[str]) -> int:
    idxs = []
    for n in needles:
        if not n:
            continue
        m = _needle_regex(n).search(lower)
        if m:
            idxs.append(m.start())
    return min(idxs) if idxs else 0


def _canonical_skill_id(skill_name: str) -> str | None:
    """Resolve a JD/CV skill label to a graph canonical id when possible."""
    lookup = _active_skill_lookup()
    normalize = getattr(lookup, "normalize", None)
    if callable(normalize):
        return normalize(skill_name)
    return None


def _skill_lists_overlap(skill_name: str, names: list[str]) -> bool:
    """True when labels refer to the same graph skill (not substring cousins).

    ``Git`` must not match ``GitLab CI/CD``. Prefer canonical id equality from
    the skill graph; fall back to exact/needle match only when neither resolves.
    """
    if not names:
        return False
    id_a = _canonical_skill_id(skill_name)
    skill_l = skill_name.strip().lower()
    for name in names:
        if not isinstance(name, str) or not name.strip():
            continue
        other_l = name.strip().lower()
        if skill_l == other_l:
            return True
        id_b = _canonical_skill_id(name)
        if id_a and id_b:
            if id_a == id_b:
                return True
            continue  # distinct graph skills — do not needle-match across them
        if id_a or id_b:
            # One resolved, one didn't — only exact equality (already checked)
            continue
        # Neither in graph: conservative needle overlap for free-text labels
        if _entry_matches(other_l, _skill_needles(skill_name)) or _entry_matches(
            skill_l, _skill_needles(name)
        ):
            return True
    return False
