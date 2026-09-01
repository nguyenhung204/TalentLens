"""Property-based tests for completeness and quantifiable coverage (Properties 17, 19).

Validates: Requirements 7.1, 7.2, 7.4, 8.2, 8.5, 8.6
"""

from hypothesis import given, settings
from hypothesis import strategies as st

from src.cv_analysis.models import CVCompletenessReport, QuantifiableAchievementResult
from src.cv_analysis.rule_based import RuleBasedAnalyzers


# --- Strategies ---

# Strings that contain quantifiable numeric patterns
_QUANTIFIABLE_FRAGMENTS = [
    "improved performance by 30%",
    "generated $2M in revenue",
    "reduced latency from 500ms to 50ms",
    "served 100K daily active users",
    "decreased response time by 60%",
    "led a team of 50 engineers",
    "achieved 99.9% uptime",
    "processed 10,000 requests per second",
    "saved $500K annually",
    "grew user base from 1K to 100K users",
    "delivered 3x faster builds",
]

# Strings that do NOT contain quantifiable numeric patterns
_NON_QUANTIFIABLE_FRAGMENTS = [
    "Developed web applications using React",
    "Managed software development lifecycle",
    "Collaborated with cross-functional teams",
    "Implemented new features for the platform",
    "Participated in code reviews and mentored juniors",
    "Responsible for backend microservices architecture",
    "Worked on improving system reliability",
    "Designed and maintained CI/CD pipelines",
]

# The 6 standard CV sections
_SECTION_NAMES = ["contact_info", "summary", "skills", "experience", "education", "projects"]


@st.composite
def experience_entries_with_mix(draw: st.DrawFn) -> list[str]:
    """Generate a list of experience entries mixing quantifiable and non-quantifiable."""
    num_quant = draw(st.integers(min_value=0, max_value=5))
    num_non_quant = draw(st.integers(min_value=0, max_value=5))

    # Ensure at least one entry total
    if num_quant == 0 and num_non_quant == 0:
        num_non_quant = 1

    quant_entries = draw(
        st.lists(
            st.sampled_from(_QUANTIFIABLE_FRAGMENTS),
            min_size=num_quant,
            max_size=num_quant,
        )
    )
    non_quant_entries = draw(
        st.lists(
            st.sampled_from(_NON_QUANTIFIABLE_FRAGMENTS),
            min_size=num_non_quant,
            max_size=num_non_quant,
        )
    )

    # Combine and shuffle
    combined = quant_entries + non_quant_entries
    return draw(st.permutations(combined))


@st.composite
def structured_data_with_sections(draw: st.DrawFn) -> dict[str, list[str]]:
    """Generate structured_data dict with random subset of 6 standard sections."""
    # Decide which sections are present (non-empty)
    present_sections = draw(
        st.lists(st.sampled_from(_SECTION_NAMES), min_size=0, max_size=6, unique=True)
    )

    data: dict[str, list[str]] = {}
    for section in _SECTION_NAMES:
        if section in present_sections:
            # Non-empty list for present sections
            data[section] = draw(
                st.lists(st.text(min_size=1, max_size=50), min_size=1, max_size=3)
            )
        else:
            data[section] = []

    return data


class TestPropertyQuantifiableAchievementDetection:
    """Property 17: Quantifiable achievement detection.

    For any experience entry containing numeric patterns, the entry SHALL be
    classified as containing quantifiable data. The quantifiable_coverage_ratio
    SHALL equal round(entries_with_quantifiable / total_entries * 100).

    **Validates: Requirements 7.1, 7.2, 7.4**
    """

    @given(entries=experience_entries_with_mix())
    @settings(max_examples=100)
    def test_quantifiable_ratio_formula_correct(self, entries: list[str]):
        """Ratio equals round(entries_with_quantifiable / total_entries * 100)."""
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.total_entries == len(entries)
        expected_ratio = round(result.entries_with_quantifiable / result.total_entries * 100)
        assert result.quantifiable_coverage_ratio == expected_ratio

    @given(entries=experience_entries_with_mix())
    @settings(max_examples=100)
    def test_quantifiable_ratio_in_valid_range(self, entries: list[str]):
        """Ratio is always in [0, 100]."""
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert 0 <= result.quantifiable_coverage_ratio <= 100

    @given(
        num_entries=st.integers(min_value=1, max_value=5),
    )
    @settings(max_examples=100)
    def test_entries_with_numbers_detected_as_quantifiable(self, num_entries: int):
        """Entries containing numeric patterns are classified as quantifiable."""
        entries = _QUANTIFIABLE_FRAGMENTS[:num_entries]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == len(entries)
        assert result.quantifiable_coverage_ratio == 100
        assert result.flagged_entries == []

    @given(
        num_entries=st.integers(min_value=1, max_value=5),
    )
    @settings(max_examples=100)
    def test_entries_without_numbers_not_detected_as_quantifiable(self, num_entries: int):
        """Entries lacking numeric patterns are not classified as quantifiable."""
        entries = _NON_QUANTIFIABLE_FRAGMENTS[:num_entries]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == 0
        assert result.quantifiable_coverage_ratio == 0
        # Coverage is diagnostic only; the current pipeline intentionally does
        # not synthesize per-entry coaching examples in this rule-based pass.
        assert result.flagged_entries == []


class TestPropertyCVCompletenessBooleanSectionReport:
    """Property 19: CV completeness boolean section report.

    For any Structured_CV_Data, the CV_Completeness_Report SHALL contain exactly
    6 boolean fields. If all 6 are true, status is "complete". If any is false,
    status is "incomplete" and missing_sections lists absent sections.

    **Validates: Requirements 8.2, 8.5, 8.6**
    """

    @given(structured_data=structured_data_with_sections())
    @settings(max_examples=100)
    def test_report_has_exactly_six_boolean_fields(
        self, structured_data: dict[str, list[str]]
    ):
        """Report contains exactly 6 boolean section fields."""
        result = RuleBasedAnalyzers.compute_completeness(structured_data, "")

        boolean_fields = [
            result.contact_info,
            result.summary,
            result.skills,
            result.experience,
            result.education,
            result.projects,
        ]
        assert len(boolean_fields) == 6
        assert all(isinstance(field, bool) for field in boolean_fields)

    @given(structured_data=structured_data_with_sections())
    @settings(max_examples=100)
    def test_all_true_means_complete(self, structured_data: dict[str, list[str]]):
        """If all 6 booleans are true, completeness_status is 'complete'."""
        result = RuleBasedAnalyzers.compute_completeness(structured_data, "")

        boolean_fields = [
            result.contact_info,
            result.summary,
            result.skills,
            result.experience,
            result.education,
            result.projects,
        ]
        if all(boolean_fields):
            assert result.completeness_status == "complete"
            assert result.missing_sections == []

    @given(structured_data=structured_data_with_sections())
    @settings(max_examples=100)
    def test_any_false_means_incomplete(self, structured_data: dict[str, list[str]]):
        """If any boolean is false, status is 'incomplete' with missing sections listed."""
        result = RuleBasedAnalyzers.compute_completeness(structured_data, "")

        boolean_fields = [
            result.contact_info,
            result.summary,
            result.skills,
            result.experience,
            result.education,
            result.projects,
        ]
        if not all(boolean_fields):
            assert result.completeness_status == "incomplete"
            assert len(result.missing_sections) > 0

    @given(structured_data=structured_data_with_sections())
    @settings(max_examples=100)
    def test_missing_sections_matches_false_fields(
        self, structured_data: dict[str, list[str]]
    ):
        """missing_sections lists exactly those sections whose boolean is false."""
        result = RuleBasedAnalyzers.compute_completeness(structured_data, "")

        field_map = {
            "contact_info": result.contact_info,
            "summary": result.summary,
            "skills": result.skills,
            "experience": result.experience,
            "education": result.education,
            "projects": result.projects,
        }

        expected_missing = [name for name, present in field_map.items() if not present]
        assert sorted(result.missing_sections) == sorted(expected_missing)
