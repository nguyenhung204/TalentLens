"""Tests for AnalysisRepository."""

from src.cv_analysis.repository import AnalysisRepository
from src.cv_analysis.models import (
    AnalysisResult,
    ATSCompatibilityResult,
    ATSWeights,
    CVCompletenessReport,
    CompetencyProfile,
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


class TestStore:
    """Tests for the store() method."""

    def test_store_persists_both_languages(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")

        repo.store("user1", "file1", result_en, result_vi)

        assert repo.get("user1", "file1", "en") is result_en
        assert repo.get("user1", "file1", "vi") is result_vi

    def test_store_overwrites_existing_results(self):
        repo = AnalysisRepository()
        old_en = _make_analysis_result("user1", "file1", "en")
        old_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", old_en, old_vi)

        new_en = _make_analysis_result("user1", "file1", "en")
        new_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", new_en, new_vi)

        assert repo.get("user1", "file1", "en") is new_en
        assert repo.get("user1", "file1", "vi") is new_vi


class TestGet:
    """Tests for the get() method."""

    def test_get_returns_none_when_not_found(self):
        repo = AnalysisRepository()
        assert repo.get("user1", "file1") is None

    def test_get_defaults_to_english(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        assert repo.get("user1", "file1") is result_en

    def test_get_retrieves_specific_language(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        assert repo.get("user1", "file1", "vi") is result_vi

    def test_get_returns_none_for_unknown_language(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        assert repo.get("user1", "file1", "fr") is None

    def test_get_isolates_by_user_id(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        assert repo.get("user2", "file1") is None

    def test_get_isolates_by_file_id(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        assert repo.get("user1", "file2") is None


class TestDeleteByFile:
    """Tests for the delete_by_file() method."""

    def test_delete_removes_both_languages(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        repo.delete_by_file("user1", "file1")

        assert repo.get("user1", "file1", "en") is None
        assert repo.get("user1", "file1", "vi") is None

    def test_delete_does_not_affect_other_files(self):
        repo = AnalysisRepository()
        result1_en = _make_analysis_result("user1", "file1", "en")
        result1_vi = _make_analysis_result("user1", "file1", "vi")
        result2_en = _make_analysis_result("user1", "file2", "en")
        result2_vi = _make_analysis_result("user1", "file2", "vi")
        repo.store("user1", "file1", result1_en, result1_vi)
        repo.store("user1", "file2", result2_en, result2_vi)

        repo.delete_by_file("user1", "file1")

        assert repo.get("user1", "file2", "en") is result2_en
        assert repo.get("user1", "file2", "vi") is result2_vi

    def test_delete_does_not_affect_other_users(self):
        repo = AnalysisRepository()
        result1_en = _make_analysis_result("user1", "file1", "en")
        result1_vi = _make_analysis_result("user1", "file1", "vi")
        result2_en = _make_analysis_result("user2", "file1", "en")
        result2_vi = _make_analysis_result("user2", "file1", "vi")
        repo.store("user1", "file1", result1_en, result1_vi)
        repo.store("user2", "file1", result2_en, result2_vi)

        repo.delete_by_file("user1", "file1")

        assert repo.get("user2", "file1", "en") is result2_en

    def test_delete_nonexistent_does_not_raise(self):
        repo = AnalysisRepository()
        # Should not raise
        repo.delete_by_file("user1", "nonexistent")


class TestExists:
    """Tests for the exists() method."""

    def test_exists_returns_true_after_store(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        assert repo.exists("user1", "file1") is True

    def test_exists_returns_false_when_not_stored(self):
        repo = AnalysisRepository()
        assert repo.exists("user1", "file1") is False

    def test_exists_returns_false_after_delete(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        repo.delete_by_file("user1", "file1")

        assert repo.exists("user1", "file1") is False

    def test_exists_isolates_by_user(self):
        repo = AnalysisRepository()
        result_en = _make_analysis_result("user1", "file1", "en")
        result_vi = _make_analysis_result("user1", "file1", "vi")
        repo.store("user1", "file1", result_en, result_vi)

        assert repo.exists("user2", "file1") is False
