"""Property-based tests for ATS scoring (Properties 1, 2, 3).

Validates: Requirements 1.1, 1.2, 1.3, 1.4
"""

from hypothesis import given, settings
from hypothesis import strategies as st

from src.cv_analysis.models import ATSWeights, ScoringComponent
from src.cv_analysis.rule_based import RuleBasedAnalyzers


# Strategy: generate 4 floats that sum to 1.0
@st.composite
def valid_weights(draw: st.DrawFn) -> ATSWeights:
    """Generate ATSWeights with 4 positive floats summing to 1.0."""
    # Draw 4 positive floats
    raw = draw(st.lists(st.floats(min_value=0.01, max_value=1.0), min_size=4, max_size=4))
    total = sum(raw)
    # Normalize to sum to 1.0
    normalized = [r / total for r in raw]
    return ATSWeights(
        structure=normalized[0],
        readability=normalized[1],
        completeness=normalized[2],
        keyword_coverage=normalized[3],
    )


class TestPropertyATSScoreRangeInvariant:
    """Property 1: ATS score range invariant.

    For any 4 sub-scores in [0,100] and valid weights summing to 1.0,
    the ATS score must be in [0, 100].

    **Validates: Requirements 1.1, 1.2**
    """

    @given(
        structure_score=st.integers(min_value=0, max_value=100),
        readability_score=st.integers(min_value=0, max_value=100),
        completeness_score=st.integers(min_value=0, max_value=100),
        keyword_coverage_score=st.integers(min_value=0, max_value=100),
        weights=valid_weights(),
    )
    @settings(max_examples=100)
    def test_ats_score_always_in_valid_range(
        self,
        structure_score: int,
        readability_score: int,
        completeness_score: int,
        keyword_coverage_score: int,
        weights: ATSWeights,
    ):
        """ATS score is always an integer in [0, 100] for valid inputs."""
        result = RuleBasedAnalyzers.compute_ats_score(
            structure_score, readability_score, completeness_score, keyword_coverage_score, weights
        )

        assert isinstance(result, int)
        assert 0 <= result <= 100


class TestPropertyATSWeightedFormulaCorrectness:
    """Property 2: ATS weighted formula correctness.

    For any 4 sub-scores in [0,100] and valid weights summing to 1.0,
    the result must equal round(w1*s1 + w2*s2 + w3*s3 + w4*s4) clamped to [0, 100].

    **Validates: Requirements 1.3**
    """

    @given(
        structure_score=st.integers(min_value=0, max_value=100),
        readability_score=st.integers(min_value=0, max_value=100),
        completeness_score=st.integers(min_value=0, max_value=100),
        keyword_coverage_score=st.integers(min_value=0, max_value=100),
        weights=valid_weights(),
    )
    @settings(max_examples=100)
    def test_ats_score_matches_weighted_formula(
        self,
        structure_score: int,
        readability_score: int,
        completeness_score: int,
        keyword_coverage_score: int,
        weights: ATSWeights,
    ):
        """ATS score equals the clamped rounded weighted sum of sub-scores."""
        result = RuleBasedAnalyzers.compute_ats_score(
            structure_score, readability_score, completeness_score, keyword_coverage_score, weights
        )

        expected_raw = (
            weights.structure * structure_score
            + weights.readability * readability_score
            + weights.completeness * completeness_score
            + weights.keyword_coverage * keyword_coverage_score
        )
        expected = max(0, min(100, round(expected_raw)))

        assert result == expected


class TestPropertyATSScoringBreakdownConsistency:
    """Property 3: ATS scoring breakdown consistency.

    For a scoring breakdown with 4 components, the sum of weighted_contributions
    must be within ±1 of overall_score (rounding tolerance).

    **Validates: Requirements 1.4**
    """

    @given(
        structure_score=st.integers(min_value=0, max_value=100),
        readability_score=st.integers(min_value=0, max_value=100),
        completeness_score=st.integers(min_value=0, max_value=100),
        keyword_coverage_score=st.integers(min_value=0, max_value=100),
        weights=valid_weights(),
    )
    @settings(max_examples=100)
    def test_breakdown_weighted_contributions_sum_to_overall(
        self,
        structure_score: int,
        readability_score: int,
        completeness_score: int,
        keyword_coverage_score: int,
        weights: ATSWeights,
    ):
        """Scoring breakdown components sum to overall ATS score within ±1."""
        overall_score = RuleBasedAnalyzers.compute_ats_score(
            structure_score, readability_score, completeness_score, keyword_coverage_score, weights
        )

        # Build the scoring breakdown as the service would
        breakdown = [
            ScoringComponent(
                factor="structure",
                score=structure_score,
                weight=weights.structure,
                weighted_contribution=weights.structure * structure_score,
            ),
            ScoringComponent(
                factor="readability",
                score=readability_score,
                weight=weights.readability,
                weighted_contribution=weights.readability * readability_score,
            ),
            ScoringComponent(
                factor="completeness",
                score=completeness_score,
                weight=weights.completeness,
                weighted_contribution=weights.completeness * completeness_score,
            ),
            ScoringComponent(
                factor="keyword_coverage",
                score=keyword_coverage_score,
                weight=weights.keyword_coverage,
                weighted_contribution=weights.keyword_coverage * keyword_coverage_score,
            ),
        ]

        assert len(breakdown) == 4

        contributions_sum = sum(comp.weighted_contribution for comp in breakdown)

        # The overall score is the clamped rounded sum, so contributions_sum
        # (before rounding) should be within ±1 of overall_score
        assert abs(contributions_sum - overall_score) <= 1
