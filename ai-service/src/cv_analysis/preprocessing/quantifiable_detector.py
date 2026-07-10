"""Quantifiable achievement detector — regex-based, no LLM."""

from __future__ import annotations

import re

# Patterns that indicate quantifiable data in CV entries
_QUANTIFIABLE_PATTERNS = [
    # Numbers followed by measurement words (allowing up to 2 words in between)
    re.compile(r'\b\d+\+?\s+(?:\w+\s+){0,2}(?:APIs?|services?|microservices?|requests?|users?|'
               r'clients?|nodes?|projects?|endpoints?|modules?|teams?|'
               r'categories|materials?|members?|certificates?|connections?)\b', re.IGNORECASE),
    # Percentages
    re.compile(r'\b\d+\s*%'),
    # Numbers with scale indicators (1K, 5M)
    re.compile(r'\b\d+[KkMm]\+?\b'),
    # Explicit numbers with + (600+, 40+, 12+)
    re.compile(r'\b\d+\+'),
    # Numbers at start of achievement context (12 microservices, 3 nodes)
    re.compile(r'\b\d+\s+\w*(?:service|node|server|cluster|pipeline|container|instance)\w*\b', re.IGNORECASE),
    # Time metrics
    re.compile(r'\b\d+\s*(?:seconds?|minutes?|hours?|days?|months?|years?)\b', re.IGNORECASE),
    # Scale numbers in context (100+ concurrent)
    re.compile(r'\b[1-9]\d{2,}\+?\s*(?:\w+\s+)?(?:concurrent|daily|monthly|active|peak)\b', re.IGNORECASE),
]


def count_quantifiable_entries(entries: list[str]) -> tuple[int, int, list[int]]:
    """Count entries that contain quantifiable achievements.

    Returns: (total_entries, entries_with_quantifiable, indices_of_quantifiable_entries)
    """
    total = len(entries)
    quantifiable_indices: list[int] = []

    for i, entry in enumerate(entries):
        if _has_quantifiable(entry):
            quantifiable_indices.append(i)

    return total, len(quantifiable_indices), quantifiable_indices


def _has_quantifiable(text: str) -> bool:
    """Check if text contains any quantifiable data."""
    for pattern in _QUANTIFIABLE_PATTERNS:
        if pattern.search(text):
            return True
    return False


def entry_has_quantifiable(text: str) -> bool:
    """Public API: check if a single entry has quantifiable data."""
    return _has_quantifiable(text)
