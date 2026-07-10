"""Property-based tests for dual-language storage (Property 27).

**Validates: Requirements 13.2**
"""

from hypothesis import given, settings
from hypothesis import strategies as st

from src.cv_analysis.repository import AnalysisRepository
from src.cv_analysis.models import (
    AnalysisResult,
    ATSCompatibilityResult,
    ATSWeights,
    CompetencyProfile,
    CVCompletenessReport,
    LayoutEvaluation,
    QuantifiableAchievementResult,
    ScoringComponent,
    SkillsAnalysisResult,
)


def _make_analysis_result(user_id: str, file_id: str, language: str) -> AnalysisResult:
    """Create a minimal valid AnalysisResult for testing."""
    return AnalysisResult(
        user_id=user_id,
        file_id=file_id,
        language=language,
        analysis_confidence=0.85,
        ats_compatibility=ATSCompatibilityResult(
            overall_score=75,
            structure_score=80,
            readability_score=70,
            completeness_score=75,
            keyword_coverage_score=72,
            weights=ATSWeights(),
            scoring_breakdown=[
                ScoringComponent(factor="structure", score=80, weight=0.30, weighted_contribution=24.0),
                ScoringComponent(factor="readability", score=70, weight=0.25, weighted_contribution=17.5),
                ScoringComponent(factor="completeness", score=75, weight=0.25, weighted_contribution=18.75),
                ScoringComponent(factor="keyword_coverage", score=72, weight=0.20, weighted_contribution=14.4),
            ],
        ),
        layout_evaluation=LayoutEvaluation(
            quality_rating="good",
            section_ordering_assessment="Well organized",
            content_density_assessment="Appropriate",
            whitespace_balance_assessment="Balanced",
            information_hierarchy_assessment="Clear",
            missing_sections=[],
            commentary="Good layout overall.",
        ),
        weakness_report=[],
        improvement_suggestions=[],
        cv_completeness=CVCompletenessReport(
            contact_info=True,
            summary=True,
            skills=True,
            experience=True,
            education=True,
            projects=True,
            completeness_status="complete",
            missing_sections=[],
        ),
        quantifiable_achievement=QuantifiableAchievementResult(
            quantifiable_coverage_ratio=80,
            total_entries=5,
            entries_with_quantifiable=4,
            flagged_entries=[],
        ),
        skills_analysis=SkillsAnalysisResult(
            well_evidenced=[],
            unsupported=[],
            implicit=[],
        ),
        competency_profile=CompetencyProfile(),
        evidence_support=[],
    )


# Strategy: non-empty identifiers (user_id, file_id)
identifier_strategy = st.text(
    alphabet=st.characters(whitelist_categories=("L", "N", "P")),
    min_size=1,
    max_size=50,
)


class TestPropertyDualLanguageStorage:
    """Property 27: Dual-language storage.

    For any completed analysis, the AnalysisRepository SHALL contain both
    an "en" and a "vi" version of the Analysis_Result for the same
    (userId, fileId) pair.

    **Validates: Requirements 13.2**
    """

    @given(
        user_id=identifier_strategy,
        file_id=identifier_strategy,
    )
    @settings(max_examples=100)
    def test_store_creates_both_language_versions(
        self,
        user_id: str,
        file_id: str,
    ):
        """After store(), both 'en' and 'vi' versions are retrievable."""
        repo = AnalysisRepository()
        result_en = _make_analysis_result(user_id, file_id, "en")
        result_vi = _make_analysis_result(user_id, file_id, "vi")

        repo.store(user_id, file_id, result_en, result_vi)

        assert repo.get(user_id, file_id, "en") is result_en
        assert repo.get(user_id, file_id, "vi") is result_vi

    @given(
        user_id=identifier_strategy,
        file_id=identifier_strategy,
    )
    @settings(max_examples=100)
    def test_exists_returns_true_after_store(
        self,
        user_id: str,
        file_id: str,
    ):
        """After store(), exists() returns True for the (userId, fileId) pair."""
        repo = AnalysisRepository()
        result_en = _make_analysis_result(user_id, file_id, "en")
        result_vi = _make_analysis_result(user_id, file_id, "vi")

        repo.store(user_id, file_id, result_en, result_vi)

        assert repo.exists(user_id, file_id) is True

    @given(
        user_id=identifier_strategy,
        file_id=identifier_strategy,
    )
    @settings(max_examples=100)
    def test_delete_removes_both_language_versions(
        self,
        user_id: str,
        file_id: str,
    ):
        """After delete_by_file(), both 'en' and 'vi' versions are gone."""
        repo = AnalysisRepository()
        result_en = _make_analysis_result(user_id, file_id, "en")
        result_vi = _make_analysis_result(user_id, file_id, "vi")

        repo.store(user_id, file_id, result_en, result_vi)
        repo.delete_by_file(user_id, file_id)

        assert repo.get(user_id, file_id, "en") is None
        assert repo.get(user_id, file_id, "vi") is None
        assert repo.exists(user_id, file_id) is False
