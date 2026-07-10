"""Property-based tests for quantifiable_detector module.

Validates: Requirements P4 (deterministic detection, no LLM judgment)
"""

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from src.cv_analysis.preprocessing.quantifiable_detector import (
    count_quantifiable_entries,
    entry_has_quantifiable,
)


# --- Strategies ---

_CV_ENTRY_ALPHABET = st.characters(
    whitelist_categories=("L", "N", "P", "Z"),
    whitelist_characters="+-/%",
)

cv_entry_text = st.text(alphabet=_CV_ENTRY_ALPHABET, min_size=0, max_size=200)

cv_entry_lists = st.lists(cv_entry_text, min_size=0, max_size=20)


class TestQuantifiableDetectorProperties:
    """Property-based tests for quantifiable_detector deterministic behavior."""

    @given(entries=cv_entry_lists)
    @settings(max_examples=100)
    def test_deterministic_counting_for_any_input(self, entries: list[str]):
        """Given any list of strings, count_quantifiable_entries always returns
        the same result when called multiple times (determinism)."""
        result1 = count_quantifiable_entries(entries)
        result2 = count_quantifiable_entries(entries)
        result3 = count_quantifiable_entries(entries)

        assert result1 == result2
        assert result2 == result3

    @given(entries=cv_entry_lists)
    @settings(max_examples=100)
    def test_count_never_exceeds_total_entries(self, entries: list[str]):
        """For any list of entries, entries_with_quantifiable <= total_entries."""
        total, quantifiable_count, indices = count_quantifiable_entries(entries)

        assert total == len(entries)
        assert quantifiable_count <= total
        assert len(indices) == quantifiable_count
        # All indices must be valid
        for idx in indices:
            assert 0 <= idx < total

    def test_empty_entries_return_zero(self):
        """Empty list returns (0, 0, [])."""
        result = count_quantifiable_entries([])

        assert result == (0, 0, [])

    @given(entry=cv_entry_text)
    @settings(max_examples=100)
    def test_entry_has_quantifiable_consistent_with_count(self, entry: str):
        """For any single entry, entry_has_quantifiable(text) result is consistent
        with including that entry in a list and checking count_quantifiable_entries."""
        single_result = entry_has_quantifiable(entry)
        _, count, indices = count_quantifiable_entries([entry])

        if single_result:
            assert count == 1
            assert indices == [0]
        else:
            assert count == 0
            assert indices == []


# Known patterns that MUST always be detected
_KNOWN_QUANTIFIABLE_PATTERNS = [
    "12 NestJS microservices",
    "40+ APIs",
    "600+ materials",
    "3 Kafka nodes",
    "100+ concurrent connections",
    "5M daily requests",
    "reduced latency by 30%",
]


@pytest.mark.parametrize("text", _KNOWN_QUANTIFIABLE_PATTERNS)
def test_known_quantifiable_patterns_always_detected(text: str):
    """Known quantifiable patterns MUST be detected by the detector."""
    assert entry_has_quantifiable(text) is True, (
        f"Expected '{text}' to be detected as quantifiable"
    )
