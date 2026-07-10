"""Property-based tests for suggestion and weakness constraints (Properties 4, 8, 9, 11, 12).

Validates: Requirements 1.5, 3.1, 3.5, 4.2, 4.3
"""

from __future__ import annotations

from unittest.mock import MagicMock

from hypothesis import given, settings, assume
from hypothesis import strategies as st

from src.cv_analysis.config import CVAnalysisConfig
from src.cv_analysis.models import (
    EvidenceReference,
    ImprovementSuggestion,
    WeaknessItem,
)
from src.cv_analysis.service import CVAnalysisService


# --- Helpers ---


def _make_service(config: CVAnalysisConfig | None = None) -> CVAnalysisService:
    """Create a CVAnalysisService with mocked dependencies for unit testing."""
    groq_client = MagicMock()
    analysis_repository = MagicMock()
    cfg = config or CVAnalysisConfig()
    return CVAnalysisService(groq_client, analysis_repository, cfg)


# --- Strategies ---


_VALID_SECTIONS = ["Summary", "Skills", "Experience", "Education", "Contact", "Projects", "General"]
_VALID_SEVERITIES = ["critical", "major", "minor"]
_VALID_WEAKNESS_TYPES = [
    "vague_description", "employment_gap", "missing_contact",
    "inconsistent_dates", "unsupported_skill",
]


@st.composite
def improvement_suggestion(draw: st.DrawFn) -> ImprovementSuggestion:
    """Generate a random ImprovementSuggestion."""
    section = draw(st.sampled_from(_VALID_SECTIONS))
    issue = draw(st.text(min_size=5, max_size=80, alphabet=st.characters(
        whitelist_categories=("L", "Zs", "Nd"), max_codepoint=127,
    )))
    # Generate recommendations with variable lengths (some > 200 to test truncation)
    rec_len = draw(st.integers(min_value=10, max_value=300))
    recommendation = draw(st.text(min_size=rec_len, max_size=rec_len, alphabet=st.characters(
        whitelist_categories=("L", "Zs", "Nd"), max_codepoint=127,
    )))
    priority = draw(st.integers(min_value=1, max_value=10))
    related = draw(st.one_of(st.none(), st.sampled_from(_VALID_WEAKNESS_TYPES)))

    return ImprovementSuggestion(
        section_reference=section,
        issue=issue,
        recommendation=recommendation,
        priority=priority,
        related_weakness_type=related,
    )


@st.composite
def unique_improvement_suggestions(draw: st.DrawFn, min_size: int = 0, max_size: int = 15) -> list[ImprovementSuggestion]:
    """Generate a list of ImprovementSuggestions with unique (section, issue) pairs."""
    count = draw(st.integers(min_value=min_size, max_value=max_size))
    suggestions: list[ImprovementSuggestion] = []
    seen: set[tuple[str, str]] = set()

    for _ in range(count):
        s = draw(improvement_suggestion())
        key = (s.section_reference, s.issue)
        if key not in seen:
            seen.add(key)
            suggestions.append(s)

    return suggestions


@st.composite
def weakness_item(draw: st.DrawFn) -> dict:
    """Generate a weakness item dict as LLM would return."""
    weakness_type = draw(st.sampled_from(_VALID_WEAKNESS_TYPES))
    severity = draw(st.sampled_from(_VALID_SEVERITIES))
    description = draw(st.text(min_size=10, max_size=100, alphabet=st.characters(
        whitelist_categories=("L", "Zs", "Nd"), max_codepoint=127,
    )))
    section = draw(st.sampled_from(_VALID_SECTIONS))

    return {
        "weakness_type": weakness_type,
        "severity": severity,
        "description": description,
        "affected_section": section,
        "evidence": {
            "evidence_type": "matched_cv_section",
            "source_text": description[:100],
            "conclusion_reference": f"Weakness in {section}",
            "evidence_status": "sufficient",
        },
    }


# --- Property 4 Tests ---


class TestPropertyLowATSScoreTriggersSuggestion:
    """Property 4: Low ATS score triggers suggestion.

    For any Analysis_Result where ATS_Compatibility_Index < 60,
    the improvement_suggestions list SHALL contain at least one suggestion
    related to ATS compatibility.

    **Validates: Requirements 1.5**
    """

    @given(
        ats_score=st.integers(min_value=0, max_value=59),
        suggestions=unique_improvement_suggestions(min_size=0, max_size=8),
        job_match_score=st.one_of(st.none(), st.integers(min_value=50, max_value=100)),
        quantifiable_ratio=st.integers(min_value=50, max_value=100),
    )
    @settings(max_examples=100)
    def test_low_ats_score_produces_ats_suggestion(
        self,
        ats_score: int,
        suggestions: list[ImprovementSuggestion],
        job_match_score: int | None,
        quantifiable_ratio: int,
    ):
        """When ATS < 60 and no existing ATS suggestion, one is added."""
        # Exclude suggestions that already mention ATS to isolate the conditional logic
        filtered = [
            s for s in suggestions
            if not (
                (s.related_weakness_type and "ats" in s.related_weakness_type.lower())
                or (s.section_reference == "General" and "ats" in s.issue.lower())
            )
        ]

        service = _make_service()
        result = service._finalize_suggestions(
            filtered, ats_score=ats_score, job_match_score=job_match_score,
            quantifiable_ratio=quantifiable_ratio,
        )

        # There must be at least one ATS-related suggestion
        has_ats_suggestion = any(
            (s.related_weakness_type and "ats" in s.related_weakness_type.lower())
            or ("ats" in s.issue.lower())
            for s in result
        )
        assert has_ats_suggestion, (
            f"ATS score {ats_score} < 60 but no ATS suggestion found in {len(result)} suggestions"
        )

    @given(
        ats_score=st.integers(min_value=60, max_value=100),
        suggestions=unique_improvement_suggestions(min_size=3, max_size=8),
        quantifiable_ratio=st.integers(min_value=50, max_value=100),
    )
    @settings(max_examples=100)
    def test_high_ats_score_does_not_inject_ats_suggestion(
        self,
        ats_score: int,
        suggestions: list[ImprovementSuggestion],
        quantifiable_ratio: int,
    ):
        """When ATS >= 60, no additional ATS suggestion is injected."""
        # Filter out any pre-existing ATS suggestions
        filtered = [
            s for s in suggestions
            if not (
                (s.related_weakness_type and "ats" in s.related_weakness_type.lower())
                or (s.section_reference == "General" and "ats" in s.issue.lower())
            )
        ]
        assume(len(filtered) >= 3)

        service = _make_service()
        result = service._finalize_suggestions(
            filtered, ats_score=ats_score, job_match_score=None,
            quantifiable_ratio=quantifiable_ratio,
        )

        # No injected ATS suggestion (the specific one added by _finalize_suggestions)
        injected_ats = [
            s for s in result
            if s.issue == "Low ATS compatibility score detected"
        ]
        assert len(injected_ats) == 0


# --- Property 8 Tests ---


class TestPropertyWeaknessCountBounds:
    """Property 8: Weakness count bounds.

    For any Analysis_Result, the Weakness_Report SHALL contain
    between 0 and 20 items inclusive.

    **Validates: Requirements 3.1**
    """

    @given(
        weakness_count=st.integers(min_value=0, max_value=30),
    )
    @settings(max_examples=100)
    def test_weakness_report_bounded_0_to_20(self, weakness_count: int):
        """Parsed weakness report never exceeds 20 items."""
        # Build an LLM result with the given number of weaknesses
        weaknesses = []
        for i in range(weakness_count):
            severity = _VALID_SEVERITIES[i % 3]
            weaknesses.append({
                "weakness_type": "vague_description",
                "severity": severity,
                "description": f"Weakness number {i}",
                "affected_section": "Experience",
                "evidence": {
                    "evidence_type": "matched_cv_section",
                    "source_text": f"Source for weakness {i}",
                    "conclusion_reference": f"Conclusion {i}",
                    "evidence_status": "sufficient",
                },
            })

        llm_result = {"weaknesses": weaknesses}
        employment_gaps: list = []

        service = _make_service()
        result = service._parse_weakness_report(llm_result, employment_gaps)

        assert 0 <= len(result) <= 20


# --- Property 9 Tests ---


class TestPropertyWeaknessSeverityOrdering:
    """Property 9: Weakness severity ordering.

    For any Weakness_Report with more than 10 items, the items SHALL be
    ordered by severity from "critical" to "major" to "minor".

    **Validates: Requirements 3.5**
    """

    @given(
        num_critical=st.integers(min_value=1, max_value=7),
        num_major=st.integers(min_value=1, max_value=7),
        num_minor=st.integers(min_value=1, max_value=7),
    )
    @settings(max_examples=100)
    def test_more_than_10_weaknesses_sorted_by_severity(
        self,
        num_critical: int,
        num_major: int,
        num_minor: int,
    ):
        """When > 10 weaknesses, they are ordered critical > major > minor."""
        total = num_critical + num_major + num_minor
        assume(total > 10)

        # Build weaknesses in shuffled order (minor, major, critical interleaved)
        weaknesses = []
        for i in range(num_minor):
            weaknesses.append({
                "weakness_type": "vague_description",
                "severity": "minor",
                "description": f"Minor issue {i}",
                "affected_section": "Skills",
                "evidence": {
                    "evidence_type": "skill_listing",
                    "source_text": f"Minor source {i}",
                    "conclusion_reference": f"Minor conclusion {i}",
                    "evidence_status": "sufficient",
                },
            })
        for i in range(num_critical):
            weaknesses.append({
                "weakness_type": "missing_contact",
                "severity": "critical",
                "description": f"Critical issue {i}",
                "affected_section": "Contact",
                "evidence": {
                    "evidence_type": "matched_cv_section",
                    "source_text": f"Critical source {i}",
                    "conclusion_reference": f"Critical conclusion {i}",
                    "evidence_status": "sufficient",
                },
            })
        for i in range(num_major):
            weaknesses.append({
                "weakness_type": "inconsistent_dates",
                "severity": "major",
                "description": f"Major issue {i}",
                "affected_section": "Experience",
                "evidence": {
                    "evidence_type": "experience_entry",
                    "source_text": f"Major source {i}",
                    "conclusion_reference": f"Major conclusion {i}",
                    "evidence_status": "sufficient",
                },
            })

        llm_result = {"weaknesses": weaknesses}
        employment_gaps: list = []

        service = _make_service()
        result = service._parse_weakness_report(llm_result, employment_gaps)

        # Only check ordering if result has > 10 items
        if len(result) > 10:
            severity_order = {"critical": 0, "major": 1, "minor": 2}
            for i in range(len(result) - 1):
                current_rank = severity_order.get(result[i].severity, 3)
                next_rank = severity_order.get(result[i + 1].severity, 3)
                assert current_rank <= next_rank, (
                    f"Weakness at index {i} ({result[i].severity}) should come before "
                    f"index {i+1} ({result[i+1].severity})"
                )


# --- Property 11 Tests ---


class TestPropertyImprovementSuggestionBoundsAndUniqueness:
    """Property 11: Improvement suggestion bounds and uniqueness.

    For any Analysis_Result, there SHALL be between 3 and 10
    Improvement_Suggestions, and no two suggestions SHALL reference
    the same issue within the same section.

    **Validates: Requirements 4.3**
    """

    @given(
        suggestions=unique_improvement_suggestions(min_size=0, max_size=15),
        ats_score=st.integers(min_value=0, max_value=100),
        job_match_score=st.one_of(st.none(), st.integers(min_value=0, max_value=100)),
        quantifiable_ratio=st.integers(min_value=0, max_value=100),
    )
    @settings(max_examples=100)
    def test_suggestion_count_between_3_and_10(
        self,
        suggestions: list[ImprovementSuggestion],
        ats_score: int,
        job_match_score: int | None,
        quantifiable_ratio: int,
    ):
        """Finalized suggestions always have 3 to 10 items."""
        service = _make_service()
        result = service._finalize_suggestions(
            suggestions, ats_score=ats_score, job_match_score=job_match_score,
            quantifiable_ratio=quantifiable_ratio,
        )

        assert 3 <= len(result) <= 10, (
            f"Expected 3-10 suggestions, got {len(result)}"
        )

    @given(
        suggestions=unique_improvement_suggestions(min_size=0, max_size=15),
        ats_score=st.integers(min_value=0, max_value=100),
        job_match_score=st.one_of(st.none(), st.integers(min_value=0, max_value=100)),
        quantifiable_ratio=st.integers(min_value=0, max_value=100),
    )
    @settings(max_examples=100)
    def test_no_duplicate_section_issue_pairs(
        self,
        suggestions: list[ImprovementSuggestion],
        ats_score: int,
        job_match_score: int | None,
        quantifiable_ratio: int,
    ):
        """No two finalized suggestions share the same (section, issue) pair."""
        service = _make_service()
        result = service._finalize_suggestions(
            suggestions, ats_score=ats_score, job_match_score=job_match_score,
            quantifiable_ratio=quantifiable_ratio,
        )

        seen: set[tuple[str, str]] = set()
        for s in result:
            key = (s.section_reference, s.issue)
            assert key not in seen, (
                f"Duplicate suggestion found: section='{s.section_reference}', issue='{s.issue}'"
            )
            seen.add(key)


# --- Property 12 Tests ---


class TestPropertySuggestionRecommendationLengthConstraint:
    """Property 12: Suggestion recommendation length constraint.

    For any Improvement_Suggestion, the recommendation field SHALL be
    no more than 200 characters.

    **Validates: Requirements 4.2**
    """

    @given(
        suggestions=unique_improvement_suggestions(min_size=1, max_size=10),
        ats_score=st.integers(min_value=0, max_value=100),
        job_match_score=st.one_of(st.none(), st.integers(min_value=0, max_value=100)),
        quantifiable_ratio=st.integers(min_value=0, max_value=100),
    )
    @settings(max_examples=100)
    def test_all_recommendations_within_200_chars(
        self,
        suggestions: list[ImprovementSuggestion],
        ats_score: int,
        job_match_score: int | None,
        quantifiable_ratio: int,
    ):
        """All finalized suggestion recommendations are ≤ 200 characters."""
        service = _make_service()
        result = service._finalize_suggestions(
            suggestions, ats_score=ats_score, job_match_score=job_match_score,
            quantifiable_ratio=quantifiable_ratio,
        )

        for s in result:
            assert len(s.recommendation) <= 200, (
                f"Recommendation too long ({len(s.recommendation)} chars): "
                f"'{s.recommendation[:50]}...'"
            )
