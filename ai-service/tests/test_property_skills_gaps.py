"""Property-based tests for skill classification and employment gaps (Properties 10, 20).

Validates: Requirements 3.3, 9.1, 9.2, 9.3, 9.5
"""

from hypothesis import given, settings, assume
from hypothesis import strategies as st

from src.cv_analysis.models import EmploymentGap, SkillsAnalysisResult
from src.cv_analysis.rule_based import RuleBasedAnalyzers
from src.cv_analysis.skill_graph import SkillNormalizer

# Use SkillNormalizer for skill lookups (replaces removed _KNOWN_TECHNICAL_TERMS)
_normalizer = SkillNormalizer()
# Build list of (skill_id, skill_name) pairs for sampling in tests
# Use the skill name in text so extract_skills can match it
_KNOWN_SKILL_TERMS: list[tuple[str, str]] = [
    (sid, _normalizer.get_skill(sid).name)
    for sid in _normalizer.get_all_skill_ids()
    if _normalizer.get_skill(sid) is not None
]


# --- Strategies ---

# Month names for generating month/year date strings
_MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]


@st.composite
def year_only_experience_entry(draw: st.DrawFn) -> str:
    """Generate an experience entry with only year-level date ranges (no months)."""
    start_year = draw(st.integers(min_value=2000, max_value=2020))
    end_year = draw(st.integers(min_value=start_year, max_value=2024))
    role = draw(st.text(alphabet=st.characters(whitelist_categories=("L", "Zs")), min_size=5, max_size=30))
    return f"{role} {start_year} - {end_year}"


@st.composite
def month_year_experience_entry(draw: st.DrawFn) -> tuple[str, int, int, int, int]:
    """Generate an experience entry with month/year dates.

    Returns (entry_text, start_month, start_year, end_month, end_year).
    """
    start_year = draw(st.integers(min_value=2000, max_value=2020))
    start_month = draw(st.integers(min_value=1, max_value=12))
    end_year = draw(st.integers(min_value=start_year, max_value=2024))
    end_month = draw(st.integers(min_value=1, max_value=12))

    # Ensure end date >= start date
    if end_year == start_year:
        end_month = draw(st.integers(min_value=start_month, max_value=12))

    start_str = f"{_MONTHS[start_month - 1]} {start_year}"
    end_str = f"{_MONTHS[end_month - 1]} {end_year}"
    role = draw(st.text(alphabet=st.characters(whitelist_categories=("L", "Zs")), min_size=5, max_size=30))
    return (f"{role} {start_str} - {end_str}", start_month, start_year, end_month, end_year)


@st.composite
def month_year_entries_with_large_gap(draw: st.DrawFn) -> list[str]:
    """Generate exactly 2 experience entries with a gap > 6 months between them."""
    # First entry: some time in 2015-2017
    start_year1 = draw(st.integers(min_value=2015, max_value=2017))
    start_month1 = draw(st.integers(min_value=1, max_value=12))
    end_year1 = draw(st.integers(min_value=start_year1, max_value=2018))
    end_month1 = draw(st.integers(min_value=1, max_value=12))
    if end_year1 == start_year1:
        end_month1 = draw(st.integers(min_value=start_month1, max_value=12))

    # Second entry: starts > 6 months after first entry ends
    gap_months = draw(st.integers(min_value=7, max_value=24))
    total_months_from_end = end_year1 * 12 + end_month1 + gap_months
    start_month2 = ((total_months_from_end - 1) % 12) + 1
    start_year2 = (total_months_from_end - 1) // 12

    # Ensure we stay in a reasonable range
    assume(start_year2 <= 2024)

    end_year2 = draw(st.integers(min_value=start_year2, max_value=min(start_year2 + 2, 2024)))
    end_month2 = draw(st.integers(min_value=1, max_value=12))
    if end_year2 == start_year2:
        end_month2 = draw(st.integers(min_value=start_month2, max_value=12))

    entry1 = f"Role A {_MONTHS[start_month1 - 1]} {start_year1} - {_MONTHS[end_month1 - 1]} {end_year1}"
    entry2 = f"Role B {_MONTHS[start_month2 - 1]} {start_year2} - {_MONTHS[end_month2 - 1]} {end_year2}"

    return [entry1, entry2]


@st.composite
def month_year_entries_no_gap(draw: st.DrawFn) -> list[str]:
    """Generate 2 consecutive experience entries with gap <= 6 months."""
    start_year1 = draw(st.integers(min_value=2015, max_value=2018))
    start_month1 = draw(st.integers(min_value=1, max_value=12))
    end_year1 = draw(st.integers(min_value=start_year1, max_value=2019))
    end_month1 = draw(st.integers(min_value=1, max_value=12))
    if end_year1 == start_year1:
        end_month1 = draw(st.integers(min_value=start_month1, max_value=12))

    # Second entry starts 0-6 months after first ends
    gap_months = draw(st.integers(min_value=0, max_value=6))
    total_months_from_end = end_year1 * 12 + end_month1 + gap_months
    start_month2 = ((total_months_from_end - 1) % 12) + 1
    start_year2 = (total_months_from_end - 1) // 12

    assume(start_year2 <= 2024)

    end_year2 = draw(st.integers(min_value=start_year2, max_value=min(start_year2 + 2, 2024)))
    end_month2 = draw(st.integers(min_value=1, max_value=12))
    if end_year2 == start_year2:
        end_month2 = draw(st.integers(min_value=start_month2, max_value=12))

    entry1 = f"Role A {_MONTHS[start_month1 - 1]} {start_year1} - {_MONTHS[end_month1 - 1]} {end_year1}"
    entry2 = f"Role B {_MONTHS[start_month2 - 1]} {start_year2} - {_MONTHS[end_month2 - 1]} {end_year2}"

    return [entry1, entry2]


@st.composite
def skill_name(draw: st.DrawFn) -> str:
    """Generate a realistic skill name (ASCII alphabetic, 3-15 chars)."""
    return draw(st.text(
        alphabet=st.characters(whitelist_categories=("L",), whitelist_characters="", max_codepoint=127),
        min_size=3,
        max_size=15,
    ))


# --- Property 10 Tests ---


class TestPropertyEmploymentGapRequiresMonthDates:
    """Property 10: Employment gap detection requires month-level dates.

    For any set of experience entries containing only year-level date ranges
    (no month information), the Weakness_Report SHALL contain zero employment
    gap weaknesses. For any experience entries with month/year dates and a gap
    exceeding 6 months, the gap SHALL be flagged.

    **Validates: Requirements 3.3**
    """

    @given(entries=st.lists(year_only_experience_entry(), min_size=1, max_size=5))
    @settings(max_examples=100)
    def test_year_only_entries_produce_no_gaps(self, entries: list[str]):
        """Year-only date ranges never produce employment gap detections."""
        gaps = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert gaps == []

    @given(entries=month_year_entries_with_large_gap())
    @settings(max_examples=100)
    def test_month_year_entries_with_large_gap_are_flagged(self, entries: list[str]):
        """Month/year entries with > 6 month gaps produce at least one gap detection."""
        gaps = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(gaps) >= 1
        for gap in gaps:
            assert isinstance(gap, EmploymentGap)
            assert gap.gap_months > 6

    @given(entries=month_year_entries_no_gap())
    @settings(max_examples=100)
    def test_month_year_entries_with_small_gap_produce_no_flags(self, entries: list[str]):
        """Month/year entries with gaps <= 6 months produce no gap detections."""
        gaps = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert gaps == []


# --- Property 20 Tests ---


class TestPropertySkillClassificationByCrossReference:
    """Property 20: Skill classification by cross-reference.

    For any skill appearing in both the skills section and at least one
    experience/project description, the classification SHALL be "well-evidenced".
    For any skill listed in the skills section but absent from experience/projects,
    the classification SHALL be "unsupported".
    For any skill demonstrated in experience/projects but not listed in the skills
    section, the classification SHALL be "implicit".

    **Validates: Requirements 9.1, 9.2, 9.3, 9.5**
    """

    @given(skill=skill_name())
    @settings(max_examples=100)
    def test_skill_in_both_lists_is_well_evidenced(self, skill: str):
        """A skill in both skills list and experience/projects is well-evidenced."""
        skills = [skill]
        experience = [f"Worked extensively with {skill} to build APIs"]
        projects: list[str] = []

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        well_evidenced_names = [s.skill_name for s in result.well_evidenced]
        assert skill in well_evidenced_names

        for assessment in result.well_evidenced:
            if assessment.skill_name == skill:
                assert assessment.classification == "well-evidenced"

    @given(skill=skill_name())
    @settings(max_examples=100)
    def test_skill_only_in_skills_list_is_unsupported(self, skill: str):
        """A skill in skills list but NOT in experience/projects is unsupported."""
        skills = [skill]
        # Experience text that does NOT contain the skill name
        experience = ["Managed a team of engineers building microservices"]
        projects = ["Built a dashboard for monitoring system metrics"]

        # Ensure the skill doesn't accidentally appear in the descriptions
        assume(skill.lower() not in " ".join(experience + projects).lower())

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        unsupported_names = [s.skill_name for s in result.unsupported]
        assert skill in unsupported_names

        for assessment in result.unsupported:
            if assessment.skill_name == skill:
                assert assessment.classification == "unsupported"

    @given(
        skill_pair=st.sampled_from(
            # Use terms longer than 2 chars and avoid special regex chars
            # (e.g., C++, C#) that can't be reliably matched via word boundaries
            [(sid, name) for sid, name in _KNOWN_SKILL_TERMS
             if len(name) > 2 and name.isascii()
             and not any(c in name for c in "#+*?()[]{}|\\^$")]
        ),
    )
    @settings(max_examples=100)
    def test_known_term_only_in_experience_is_implicit(self, skill_pair: tuple[str, str]):
        """A known tech term in experience but not in skills list is implicit."""
        skill_id, skill_name = skill_pair
        skills: list[str] = []  # No explicit skills
        experience = [f"Built production systems using {skill_name} and deployed to cloud"]
        projects: list[str] = []

        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills, experience, projects, normalizer=_normalizer
        )

        implicit_names = [s.skill_name.lower() for s in result.implicit]
        assert skill_name.lower() in implicit_names

        for assessment in result.implicit:
            if assessment.skill_name.lower() == skill_name.lower():
                assert assessment.classification == "implicit"
