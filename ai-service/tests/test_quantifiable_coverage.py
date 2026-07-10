"""Unit tests for RuleBasedAnalyzers.compute_quantifiable_coverage."""

import sys
sys.path.insert(0, "src")

from cv_analysis.rule_based import RuleBasedAnalyzers


def test_empty_list_returns_zeros():
    result = RuleBasedAnalyzers.compute_quantifiable_coverage([])
    assert result.quantifiable_coverage_ratio == 0
    assert result.total_entries == 0
    assert result.entries_with_quantifiable == 0
    assert result.flagged_entries == []


def test_all_entries_quantifiable():
    entries = [
        "Improved application performance by 30%",
        "Generated $2M in revenue for the team",
        "Reduced latency from 500ms to 50ms",
        "Served 100K daily active users",
    ]
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)
    assert result.quantifiable_coverage_ratio == 100
    assert result.total_entries == 4
    assert result.entries_with_quantifiable == 4
    assert result.flagged_entries == []


def test_no_entries_quantifiable():
    entries = [
        "Worked on the backend team",
        "Helped with project delivery",
        "Participated in code reviews",
    ]
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)
    assert result.quantifiable_coverage_ratio == 0
    assert result.total_entries == 3
    assert result.entries_with_quantifiable == 0
    assert len(result.flagged_entries) == 3


def test_mixed_entries_ratio():
    entries = [
        "Improved response time by 40%",
        "Worked on the backend team",
        "Managed database migrations",
        "Reduced costs by $500K annually",
    ]
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)
    assert result.quantifiable_coverage_ratio == 50
    assert result.total_entries == 4
    assert result.entries_with_quantifiable == 2
    assert len(result.flagged_entries) == 2


def test_flagged_entries_have_before_after():
    entries = ["Worked on the backend team", "Led a development team"]
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)
    for flagged in result.flagged_entries:
        assert flagged.before_example != ""
        assert flagged.after_example != ""
        assert flagged.entry_text == flagged.before_example


def test_percentage_detection():
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(["Increased revenue by 25%"])
    assert result.entries_with_quantifiable == 1


def test_currency_detection():
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(["$1.5M ARR"])
    assert result.entries_with_quantifiable == 1


def test_user_count_detection():
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(["100K users on the platform"])
    assert result.entries_with_quantifiable == 1


def test_time_metric_detection():
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(["Reduced from 200ms to 50ms"])
    assert result.entries_with_quantifiable == 1


def test_multiplier_detection():
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(["3x faster deployment"])
    assert result.entries_with_quantifiable == 1


def test_no_quantifiable_in_vague_text():
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(["Led team of developers"])
    assert result.entries_with_quantifiable == 0


def test_ratio_rounding():
    entries = ["Improved by 50%", "Worked on stuff", "Did things"]
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)
    # round(1/3 * 100) = 33
    assert result.quantifiable_coverage_ratio == 33


def test_after_example_matches_context():
    """After examples should relate to the entry content."""
    entries = ["Optimized the database queries for better performance"]
    result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)
    assert len(result.flagged_entries) == 1
    # Should match the "improv/optimiz" template
    assert "Optimized" in result.flagged_entries[0].after_example or "%" in result.flagged_entries[0].after_example
