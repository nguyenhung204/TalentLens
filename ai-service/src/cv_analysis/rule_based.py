"""Backward-compatible facade for focused deterministic CV rules.

New code may import individual functions from the cv_analysis.rules package.
"""

from .rules import (
    classify_skills_evidence,
    compute_completeness,
    compute_confidence,
    compute_quantifiable_coverage,
    detect_employment_gaps,
    estimate_total_experience_years,
    extract_years_mentioned,
)


class RuleBasedAnalyzers:
    """Stable class facade retained for existing callers."""

    compute_completeness = staticmethod(compute_completeness)
    estimate_total_experience_years = staticmethod(estimate_total_experience_years)
    extract_years_mentioned = staticmethod(extract_years_mentioned)
    compute_confidence = staticmethod(compute_confidence)
    compute_quantifiable_coverage = staticmethod(compute_quantifiable_coverage)
    detect_employment_gaps = staticmethod(detect_employment_gaps)
    classify_skills_evidence = staticmethod(classify_skills_evidence)


__all__ = ["RuleBasedAnalyzers"]
