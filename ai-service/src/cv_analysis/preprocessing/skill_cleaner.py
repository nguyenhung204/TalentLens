"""Skill cleaning — filter sub-descriptions, normalize names."""

from __future__ import annotations

import re

# Sub-descriptions that are NOT standalone skills
_NON_SKILL_ITEMS = {
    "volumes", "branching", "merging", "workflow", "multi-stage builds",
    "domain-based routing configuration", "deployment strategies",
    "running non-root users", "images", "containers", "pods",
    "services", "ingress", "configmaps", "secrets", "nodeport",
    "container orchestration", "networking", "packet flow",
}


def clean_skills(raw_skills: list[str]) -> list[str]:
    """Clean and filter skill names from structured_data.

    Removes:
    - Sub-descriptions (volumes, branching, merging...)
    - Trailing punctuation and parentheses fragments
    - Items > 6 words (sentence fragments)
    - Empty/very short items
    """
    filtered: list[str] = []
    seen_lower: set[str] = set()

    for skill in raw_skills:
        # Clean punctuation artifacts
        skill = re.sub(r'[.)\]]+$', '', skill).strip()
        skill = re.sub(r'^[(\[]+', '', skill).strip()

        skill_lower = skill.lower().strip()

        # Skip empty or very short
        if len(skill_lower) < 2:
            continue

        # Skip known non-skill items
        if skill_lower in _NON_SKILL_ITEMS:
            continue

        # Skip items > 6 words (likely sentence fragments)
        if len(skill_lower.split()) > 6:
            continue

        # Skip items ending with sentence patterns
        if skill_lower.endswith(('.', ':', ';')):
            continue

        # Deduplicate (case-insensitive)
        if skill_lower in seen_lower:
            continue
        seen_lower.add(skill_lower)

        filtered.append(skill)

    return filtered
