"""Property-based tests for graceful degradation without LLM (Property 30).

**Validates: Requirements 16.7**

Property 30: For any analysis where the LLM_Service is unavailable, the returned
AnalysisResult SHALL contain a valid CV_Completeness_Report and
quantifiable_coverage_ratio (rule-based fields), along with a notification
indicating LLM-powered analysis is temporarily unavailable.
"""

from __future__ import annotations

from unittest.mock import MagicMock

from hypothesis import given, settings
from hypothesis import strategies as st

from src.cv_analysis.config import CVAnalysisConfig
from src.cv_analysis.models import (
    AnalysisResult,
    CVCompletenessReport,
    QuantifiableAchievementResult,
)
from src.cv_analysis.service import CVAnalysisService
from src.cv_analysis.groq_client import GroqLLMClientError


# --- Strategies ---

# Standard CV section keys
CV_SECTIONS = ["contact_info", "summary", "skills", "experience", "education", "projects"]


@st.composite
def structured_data_strategy(draw: st.DrawFn) -> dict[str, list[str]]:
    """Generate valid structured_data dictionaries with varying section content."""
    data: dict[str, list[str]] = {}

    # Each section may or may not be present, with variable entries
    for section in CV_SECTIONS:
        include = draw(st.booleans())
        if include:
            entries = draw(st.lists(
                st.text(min_size=5, max_size=150, alphabet=st.characters(
                    whitelist_categories=("L", "Zs", "Nd", "Po"), max_codepoint=127,
                )),
                min_size=1,
                max_size=5,
            ))
            data[section] = entries

    # Ensure at least one section exists to avoid completely empty input
    if not data:
        data["skills"] = [draw(st.text(
            min_size=5, max_size=50,
            alphabet=st.characters(whitelist_categories=("L", "Zs"), max_codepoint=127),
        ))]

    return data


@st.composite
def structured_data_with_experience(draw: st.DrawFn) -> dict[str, list[str]]:
    """Generate structured_data that always includes experience entries."""
    data = draw(structured_data_strategy())

    # Ensure experience section exists with at least one entry
    if "experience" not in data or not data["experience"]:
        entries = draw(st.lists(
            st.text(min_size=10, max_size=150, alphabet=st.characters(
                whitelist_categories=("L", "Zs", "Nd", "Po"), max_codepoint=127,
            )),
            min_size=1,
            max_size=5,
        ))
        data["experience"] = entries

    return data


# --- Helpers ---


def _make_service_with_failing_llm() -> CVAnalysisService:
    """Create a CVAnalysisService where the LLM client raises connection error."""
    groq_client = MagicMock()
    groq_client.generate_json.side_effect = GroqLLMClientError(
        "Groq API connection failed for model=test: Connection refused",
        model="test-model",
    )
    analysis_repository = MagicMock()
    config = CVAnalysisConfig()
    return CVAnalysisService(groq_client, analysis_repository, config)


def _analyze_with_llm_unavailable(
    service: CVAnalysisService,
    structured_data: dict[str, list[str]],
) -> AnalysisResult:
    """Exercise the LLM fallback with no external database dependency."""
    return service._analyze_sync_v1(
        user_id="test-user",
        file_id="test-file",
        structured_data=structured_data,
    )


# --- Property 30 Tests ---


class TestPropertyGracefulDegradationWithoutLLM:
    """Property 30: Graceful degradation without LLM.

    For any analysis where the LLM_Service is unavailable, the returned
    AnalysisResult SHALL contain a valid CV_Completeness_Report and
    quantifiable_coverage_ratio (rule-based fields), along with a notification
    indicating LLM-powered analysis is temporarily unavailable.

    **Validates: Requirements 16.7**
    """

    @given(structured_data=structured_data_strategy())
    # This validates recovery semantics across the complete V1 analysis path;
    # latency is covered separately and is not a Hypothesis correctness oracle.
    @settings(max_examples=100, deadline=None)
    def test_returns_valid_completeness_report_when_llm_unavailable(
        self,
        structured_data: dict[str, list[str]],
    ):
        """Rule-based CV completeness report is valid when LLM is unavailable."""
        service = _make_service_with_failing_llm()

        result = _analyze_with_llm_unavailable(service, structured_data)

        # Result is a valid AnalysisResult
        assert isinstance(result, AnalysisResult)

        # CV completeness report has correct boolean fields
        report = result.cv_completeness
        assert isinstance(report, CVCompletenessReport)
        assert isinstance(report.contact_info, bool)
        assert isinstance(report.summary, bool)
        assert isinstance(report.skills, bool)
        assert isinstance(report.experience, bool)
        assert isinstance(report.education, bool)
        assert isinstance(report.projects, bool)

        # Completeness status is consistent with boolean fields
        all_present = all([
            report.contact_info,
            report.summary,
            report.skills,
            report.experience,
            report.education,
            report.projects,
        ])
        if all_present:
            assert report.completeness_status == "complete"
        else:
            assert report.completeness_status == "incomplete"
            assert len(report.missing_sections) > 0

    @given(structured_data=structured_data_with_experience())
    @settings(max_examples=100, deadline=None)
    def test_returns_valid_quantifiable_coverage_when_llm_unavailable(
        self,
        structured_data: dict[str, list[str]],
    ):
        """Rule-based quantifiable coverage ratio is computed when LLM is unavailable."""
        service = _make_service_with_failing_llm()

        result = _analyze_with_llm_unavailable(service, structured_data)

        # Quantifiable achievement result is valid
        qa = result.quantifiable_achievement
        assert isinstance(qa, QuantifiableAchievementResult)
        assert 0 <= qa.quantifiable_coverage_ratio <= 100
        assert qa.total_entries >= 0
        assert qa.entries_with_quantifiable >= 0
        assert qa.entries_with_quantifiable <= qa.total_entries

        # Ratio is correctly computed
        if qa.total_entries > 0:
            expected_ratio = round(qa.entries_with_quantifiable / qa.total_entries * 100)
            assert qa.quantifiable_coverage_ratio == expected_ratio

    @given(structured_data=structured_data_strategy())
    @settings(max_examples=100, deadline=None)
    def test_includes_llm_unavailable_notification(
        self,
        structured_data: dict[str, list[str]],
    ):
        """Result includes a notification that LLM analysis is temporarily unavailable."""
        service = _make_service_with_failing_llm()

        result = _analyze_with_llm_unavailable(service, structured_data)

        # Check that the hr_briefing surfaces an LLM unavailability notification
        briefing = result.hr_briefing
        assert briefing is not None
        texts = [briefing.recommendation_rationale]
        if briefing.layout:
            texts.append(briefing.layout.commentary)
        texts.extend(r.description for r in briefing.risk_flags)
        has_llm_unavailable_notification = any(
            "unavailable" in t.lower() for t in texts if t
        )
        assert has_llm_unavailable_notification, (
            "Result should contain a notification indicating LLM-powered analysis "
            f"is temporarily unavailable. hr_briefing text: {texts}"
        )

    @given(structured_data=structured_data_strategy())
    @settings(max_examples=100, deadline=None)
    def test_result_has_valid_structure_when_llm_unavailable(
        self,
        structured_data: dict[str, list[str]],
    ):
        """The returned AnalysisResult has all required fields populated."""
        service = _make_service_with_failing_llm()

        result = _analyze_with_llm_unavailable(service, structured_data)

        # Verify AnalysisResult has all required top-level fields
        assert result.user_id == "test-user"
        assert result.file_id == "test-file"
        assert result.language in ("en", "vi")
        assert 0.0 <= result.analysis_confidence <= 1.0
        assert result.hr_briefing is not None
        assert result.hr_briefing.layout is not None
        assert result.hr_briefing.risk_flags is not None
        assert result.hr_briefing.interview_probes is not None
        assert result.cv_completeness is not None
        assert result.quantifiable_achievement is not None
        assert result.skills_analysis is not None
        assert result.competency_profile is not None
        assert result.evidence_support is not None
        assert result.analysis_duration_ms >= 0

    @given(structured_data=structured_data_strategy())
    @settings(max_examples=100, deadline=None)
    def test_failure_reason_set_to_connection_refused(
        self,
        structured_data: dict[str, list[str]],
    ):
        """Service records the failure reason as llm_connection_refused."""
        service = _make_service_with_failing_llm()

        _analyze_with_llm_unavailable(service, structured_data)

        assert service.last_failure_reason == "llm_connection_refused"
