"""Unit tests for CVAnalysisService._finalize_suggestions logic."""

import pytest

from src.cv_analysis.config import CVAnalysisConfig
from src.cv_analysis.models import ImprovementSuggestion
from src.cv_analysis.service import CVAnalysisService
from unittest.mock import MagicMock
from src.cv_analysis.repository import AnalysisRepository
from src.cv_analysis.groq_client import GroqLLMClient


@pytest.fixture
def service():
    """Create a CVAnalysisService with default config for testing _finalize_suggestions."""
    client = MagicMock(spec=GroqLLMClient)
    repo = AnalysisRepository()
    config = CVAnalysisConfig()
    return CVAnalysisService(groq_client=client, analysis_repository=repo, config=config)


def _make_suggestion(
    section: str = "Experience",
    issue: str = "Some issue",
    recommendation: str = "Fix it",
    priority: int = 1,
    related_weakness_type: str | None = None,
) -> ImprovementSuggestion:
    return ImprovementSuggestion(
        section_reference=section,
        issue=issue,
        recommendation=recommendation,
        priority=priority,
        related_weakness_type=related_weakness_type,
    )


class TestDeduplication:
    """Tests for removing duplicate (section_reference, issue) combinations."""

    def test_removes_exact_duplicates(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Missing evidence", priority=1),
            _make_suggestion(section="Skills", issue="Missing evidence", priority=2),
            _make_suggestion(section="Experience", issue="Vague description", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        issues = [(s.section_reference, s.issue) for s in result]
        assert len(issues) == len(set(issues))
        assert len(result) >= 3  # min 3 guaranteed

    def test_keeps_different_issues_in_same_section(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
            _make_suggestion(section="Skills", issue="Issue B", priority=2),
            _make_suggestion(section="Skills", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        assert len(result) == 3


class TestConditionalSuggestions:
    """Tests for ATS, job match, and quantifiable conditional suggestions."""

    def test_ats_suggestion_added_when_ats_below_60(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
            _make_suggestion(section="Experience", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=45, job_match_score=None, quantifiable_ratio=80)

        has_ats = any(
            s.related_weakness_type and "ats" in s.related_weakness_type.lower()
            for s in result
        )
        assert has_ats

    def test_no_duplicate_ats_suggestion_when_already_present(self, service):
        suggestions = [
            _make_suggestion(section="General", issue="Low ATS compatibility", priority=1, related_weakness_type="ats_compatibility"),
            _make_suggestion(section="Experience", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=45, job_match_score=None, quantifiable_ratio=80)

        ats_count = sum(
            1 for s in result
            if s.related_weakness_type and "ats" in s.related_weakness_type.lower()
        )
        assert ats_count == 1

    def test_no_ats_suggestion_when_ats_score_60_or_above(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
            _make_suggestion(section="Experience", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=60, job_match_score=None, quantifiable_ratio=80)

        has_ats_conditional = any(
            s.issue == "Low ATS compatibility score detected" for s in result
        )
        assert not has_ats_conditional

    def test_job_match_suggestion_added_when_match_below_50(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
            _make_suggestion(section="Experience", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=40, quantifiable_ratio=80)

        has_job = any(
            "job" in s.issue.lower() or "match" in s.issue.lower()
            for s in result
        )
        assert has_job

    def test_no_job_match_suggestion_when_score_50_or_above(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
            _make_suggestion(section="Experience", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=50, quantifiable_ratio=80)

        has_job_conditional = any(
            s.issue == "Low job match score - missing skills from job description" for s in result
        )
        assert not has_job_conditional

    def test_no_job_match_suggestion_when_score_is_none(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
            _make_suggestion(section="Experience", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        has_job_conditional = any(
            s.issue == "Low job match score - missing skills from job description" for s in result
        )
        assert not has_job_conditional

    def test_quantifiable_suggestion_added_when_ratio_below_50(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
            _make_suggestion(section="Education", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=30)

        has_quant = any(
            "quantif" in s.issue.lower() or "measur" in s.issue.lower()
            for s in result
        )
        assert has_quant

    def test_no_quantifiable_suggestion_when_ratio_50_or_above(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
            _make_suggestion(section="Experience", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=50)

        has_quant_conditional = any(
            s.issue == "Low quantifiable achievement coverage" for s in result
        )
        assert not has_quant_conditional


class TestMinimumSuggestions:
    """Tests for ensuring minimum 3 suggestions via best-practice fallbacks."""

    def test_fills_to_minimum_3_with_best_practices(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=1),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        assert len(result) >= 3

    def test_empty_input_generates_3_best_practice_suggestions(self, service):
        result = service._finalize_suggestions([], ats_score=80, job_match_score=None, quantifiable_ratio=80)

        assert len(result) == 3

    def test_best_practices_are_not_duplicated_with_existing(self, service):
        # Use an issue that matches a best-practice suggestion
        suggestions = [
            _make_suggestion(
                section="Experience",
                issue="Experience entries could benefit from quantified results",
                priority=1,
            ),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        issues = [(s.section_reference, s.issue) for s in result]
        assert len(issues) == len(set(issues))
        assert len(result) >= 3


class TestMaximumSuggestions:
    """Tests for enforcing maximum 10 suggestions."""

    def test_truncates_to_10_suggestions(self, service):
        suggestions = [
            _make_suggestion(section=f"Section{i}", issue=f"Issue {i}", priority=i)
            for i in range(1, 15)
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        assert len(result) <= 10

    def test_conditional_suggestions_included_within_max(self, service):
        # 9 suggestions + low ATS should add one, but still cap at 10
        suggestions = [
            _make_suggestion(section=f"Section{i}", issue=f"Issue {i}", priority=i)
            for i in range(1, 10)
        ]

        result = service._finalize_suggestions(suggestions, ats_score=45, job_match_score=30, quantifiable_ratio=20)

        assert len(result) <= 10


class TestPriorityOrdering:
    """Tests for priority-based sorting."""

    def test_suggestions_sorted_by_priority(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", priority=3),
            _make_suggestion(section="Experience", issue="Issue B", priority=1),
            _make_suggestion(section="Summary", issue="Issue C", priority=2),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        priorities = [s.priority for s in result]
        assert priorities == sorted(priorities)


class TestRecommendationLength:
    """Tests for 200 character limit on recommendation field."""

    def test_truncates_long_recommendations(self, service):
        long_rec = "x" * 300
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", recommendation=long_rec, priority=1),
            _make_suggestion(section="Experience", issue="Issue B", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        for s in result:
            assert len(s.recommendation) <= 200

    def test_does_not_truncate_short_recommendations(self, service):
        suggestions = [
            _make_suggestion(section="Skills", issue="Issue A", recommendation="Short rec", priority=1),
            _make_suggestion(section="Experience", issue="Issue B", recommendation="Another", priority=2),
            _make_suggestion(section="Summary", issue="Issue C", recommendation="Third", priority=3),
        ]

        result = service._finalize_suggestions(suggestions, ats_score=80, job_match_score=None, quantifiable_ratio=80)

        assert result[0].recommendation == "Short rec"
