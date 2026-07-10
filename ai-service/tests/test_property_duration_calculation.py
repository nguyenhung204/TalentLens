"""Property-based tests for duration calculation (Property 21).

**Validates: Requirements 9.4, 9.7**

Property 21: For any experience entries with only year-level date ranges,
the experience_duration field SHALL be None (omitted). When month/year ranges
are available, the duration per domain SHALL be the sum of role durations
where that domain is evidenced.
"""

from hypothesis import given, settings, assume
from hypothesis import strategies as st

from src.cv_analysis.rule_based import RuleBasedAnalyzers
from src.cv_analysis.skill_graph import SkillNormalizer

# Use SkillNormalizer for domain lookups (replaces removed _SKILL_TO_DOMAIN)
_normalizer = SkillNormalizer()


def _get_domain(skill: str) -> str | None:
    """Get domain for a skill via normalizer (replaces _SKILL_TO_DOMAIN lookup)."""
    skill_id = _normalizer.normalize(skill)
    if skill_id:
        domain = _normalizer.get_domain(skill_id)
        return domain if domain else None
    return None


# --- Strategies ---

_MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]

# Skills mapped to specific domains for deterministic testing
_BACKEND_SKILLS = ["python", "java", "django", "flask", "fastapi", "spring"]
_FRONTEND_SKILLS = ["javascript", "typescript", "react", "angular", "vue"]


@st.composite
def year_only_experience_entry_with_skill(draw: st.DrawFn) -> tuple[str, str]:
    """Generate an experience entry with year-only dates and a known skill mention."""
    skill = draw(st.sampled_from(_BACKEND_SKILLS + _FRONTEND_SKILLS))
    start_year = draw(st.integers(min_value=2000, max_value=2020))
    end_year = draw(st.integers(min_value=start_year, max_value=2024))
    return (f"Worked with {skill} on backend services {start_year} - {end_year}", skill)


@st.composite
def month_year_experience_entry_with_skill(draw: st.DrawFn) -> tuple[str, str, int, int, int, int]:
    """Generate experience entry with month/year dates and a known skill.

    Returns (entry_text, skill, start_month, start_year, end_month, end_year).
    """
    skill = draw(st.sampled_from(_BACKEND_SKILLS + _FRONTEND_SKILLS))
    start_year = draw(st.integers(min_value=2000, max_value=2020))
    start_month = draw(st.integers(min_value=1, max_value=12))
    end_year = draw(st.integers(min_value=start_year, max_value=2024))
    end_month = draw(st.integers(min_value=1, max_value=12))

    # Ensure end date >= start date
    if end_year == start_year:
        end_month = draw(st.integers(min_value=start_month, max_value=12))

    start_str = f"{_MONTHS[start_month - 1]} {start_year}"
    end_str = f"{_MONTHS[end_month - 1]} {end_year}"
    entry = f"Built systems using {skill} {start_str} - {end_str}"

    return (entry, skill, start_month, start_year, end_month, end_year)


class TestPropertyDurationCalculation:
    """Property 21: Duration calculation requires month-level dates.

    **Validates: Requirements 9.4, 9.7**
    """

    @given(
        entries_with_skills=st.lists(
            year_only_experience_entry_with_skill(),
            min_size=1,
            max_size=5,
        )
    )
    @settings(max_examples=100)
    def test_year_only_entries_produce_none_duration(
        self, entries_with_skills: list[tuple[str, str]]
    ):
        """Year-only date ranges result in experience_duration being None."""
        entries = [e[0] for e in entries_with_skills]
        skills = list({e[1] for e in entries_with_skills})

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, entries, [], normalizer=_normalizer)

        assert result.experience_duration is None

    @given(data=month_year_experience_entry_with_skill())
    @settings(max_examples=100)
    def test_month_year_entries_produce_non_none_duration(
        self, data: tuple[str, str, int, int, int, int]
    ):
        """Month/year date ranges result in experience_duration being not None."""
        entry_text, skill, start_month, start_year, end_month, end_year = data

        result = RuleBasedAnalyzers.classify_skills_evidence(
            [skill], [entry_text], [], normalizer=_normalizer
        )

        # Duration should be computed (not None) when month/year dates are present
        assert result.experience_duration is not None
        assert isinstance(result.experience_duration, dict)

    @given(data=month_year_experience_entry_with_skill())
    @settings(max_examples=100)
    def test_duration_sum_is_correct_for_single_entry(
        self, data: tuple[str, str, int, int, int, int]
    ):
        """Duration for a single entry equals (end - start) in years."""
        entry_text, skill, start_month, start_year, end_month, end_year = data

        result = RuleBasedAnalyzers.classify_skills_evidence(
            [skill], [entry_text], [], normalizer=_normalizer
        )

        # Calculate expected months
        expected_months = (end_year - start_year) * 12 + (end_month - start_month)
        expected_years = round(expected_months / 12.0, 1)

        domain = _get_domain(skill)
        assume(domain is not None)

        assert result.experience_duration is not None
        if expected_years > 0:
            assert domain in result.experience_duration
            assert result.experience_duration[domain] == expected_years
        else:
            # Zero-month duration: domain may be present with 0.0 or absent
            if domain in result.experience_duration:
                assert result.experience_duration[domain] == 0.0

    @given(
        data1=month_year_experience_entry_with_skill(),
        data2=month_year_experience_entry_with_skill(),
    )
    @settings(max_examples=100)
    def test_duration_sums_across_entries_in_same_domain(
        self,
        data1: tuple[str, str, int, int, int, int],
        data2: tuple[str, str, int, int, int, int],
    ):
        """Duration per domain is the sum of role durations for entries in that domain."""
        entry1, skill1, sm1, sy1, em1, ey1 = data1
        entry2, skill2, sm2, sy2, em2, ey2 = data2

        domain1 = _get_domain(skill1)
        domain2 = _get_domain(skill2)
        assume(domain1 is not None)
        assume(domain2 is not None)
        # Force same domain for summing test
        assume(domain1 == domain2)

        skills = list({skill1, skill2})
        entries = [entry1, entry2]

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, entries, [], normalizer=_normalizer)

        assert result.experience_duration is not None

        months1 = (ey1 - sy1) * 12 + (em1 - sm1)
        months2 = (ey2 - sy2) * 12 + (em2 - sm2)
        expected_total_years = round((months1 + months2) / 12.0, 1)

        if expected_total_years > 0:
            assert domain1 in result.experience_duration
            assert result.experience_duration[domain1] == expected_total_years

    @given(
        entries_with_skills=st.lists(
            year_only_experience_entry_with_skill(),
            min_size=1,
            max_size=3,
        )
    )
    @settings(max_examples=100)
    def test_no_skills_with_year_only_returns_none(
        self, entries_with_skills: list[tuple[str, str]]
    ):
        """Even with no explicit skills list, year-only entries return None duration."""
        entries = [e[0] for e in entries_with_skills]

        result = RuleBasedAnalyzers.classify_skills_evidence([], entries, [], normalizer=_normalizer)

        assert result.experience_duration is None
