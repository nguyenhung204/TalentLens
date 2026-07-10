"""Property-based tests for job match analysis (Properties 13, 14, 15, 16).

Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 5.8, 5.9, 6.2, 6.3, 6.5
"""

from __future__ import annotations

from unittest.mock import MagicMock

from hypothesis import given, settings, assume
from hypothesis import strategies as st

from src.cv_analysis.config import CVAnalysisConfig
from src.cv_analysis.models import (
    JobMatchReport,
    MissingSkillsAnalysis,
    MissingSkillItem,
    MissingRequirement,
)
from src.cv_analysis.service import CVAnalysisService
from src.extraction.jd_analyzer import JDAnalysisResult


# --- Helpers ---


def _make_service(config: CVAnalysisConfig | None = None) -> CVAnalysisService:
    """Create a CVAnalysisService with mocked dependencies for unit testing."""
    groq_client = MagicMock()
    analysis_repository = MagicMock()
    cfg = config or CVAnalysisConfig()
    return CVAnalysisService(groq_client, analysis_repository, cfg)


def _make_jd(
    required_skills: list[str] | None = None,
    competencies: list[str] | None = None,
    key_responsibilities: list[str] | None = None,
) -> JDAnalysisResult:
    """Create a JDAnalysisResult for testing."""
    return JDAnalysisResult(
        jd_id="jd-test",
        competencies=competencies or [],
        required_skills=required_skills or [],
        experience_level="mid",
        key_responsibilities=key_responsibilities or [],
        processing_time_ms=100,
    )


# --- Strategies ---

# Simple skill-like strings (lowercase alpha, no spaces to avoid substring matching ambiguity)
_skill_text = st.text(
    min_size=4, max_size=20,
    alphabet=st.characters(whitelist_categories=("Ll",), max_codepoint=122),
).filter(lambda s: len(s.strip()) >= 4)

# Responsibility-like strings with words > 3 chars for matching logic
_responsibility_text = st.lists(
    st.text(min_size=5, max_size=12, alphabet=st.characters(whitelist_categories=("Ll",), max_codepoint=122)),
    min_size=2, max_size=5,
).map(lambda words: " ".join(words))


@st.composite
def jd_and_cv_data(draw: st.DrawFn) -> tuple[JDAnalysisResult, dict[str, list[str]]]:
    """Generate a JD and CV structured data with some overlap for realistic matching."""
    # Generate skill lists
    all_skills = draw(st.lists(_skill_text, min_size=1, max_size=8, unique=True))
    # Split into matched and unmatched
    split_idx = draw(st.integers(min_value=0, max_value=len(all_skills)))
    matched_skills = all_skills[:split_idx]
    unmatched_skills = all_skills[split_idx:]

    required_skills = matched_skills + unmatched_skills

    # Generate competencies
    all_comps = draw(st.lists(_skill_text, min_size=0, max_size=5, unique=True))
    comp_split = draw(st.integers(min_value=0, max_value=len(all_comps)))
    matched_comps = all_comps[:comp_split]
    unmatched_comps = all_comps[comp_split:]
    competencies = matched_comps + unmatched_comps

    # Generate responsibilities
    all_resps = draw(st.lists(_responsibility_text, min_size=0, max_size=5, unique=True))
    resp_split = draw(st.integers(min_value=0, max_value=len(all_resps)))
    matched_resps = all_resps[:resp_split]

    # Build CV structured data containing matched items
    cv_skills = matched_skills[:]
    cv_experience = [r for r in matched_resps]
    # Add matched competencies to experience text
    cv_experience += [f"demonstrated {c} in projects" for c in matched_comps]

    structured_data: dict[str, list[str]] = {
        "skills": cv_skills,
        "experience": cv_experience,
        "projects": [],
    }

    jd = _make_jd(
        required_skills=required_skills,
        competencies=competencies,
        key_responsibilities=all_resps,
    )

    # Ensure at least one category has content so match is computed
    assume(len(required_skills) > 0 or len(competencies) > 0 or len(all_resps) > 0)

    return jd, structured_data


@st.composite
def empty_jd(draw: st.DrawFn) -> JDAnalysisResult:
    """Generate a JD with zero skills, zero competencies, zero responsibilities."""
    return JDAnalysisResult(
        jd_id=draw(st.text(min_size=1, max_size=10, alphabet=st.characters(
            whitelist_categories=("Ll", "Nd"), max_codepoint=122,
        ))),
        competencies=[],
        required_skills=[],
        experience_level=draw(st.sampled_from(["junior", "mid", "senior"])),
        key_responsibilities=[],
        processing_time_ms=draw(st.integers(min_value=1, max_value=5000)),
    )


# --- Property 13 Tests ---


class TestPropertyJobMatchPercentageFormula:
    """Property 13: Job match percentage formula correctness.

    For any set of JD keywords/skills/responsibilities and CV content,
    each match percentage SHALL equal round(matched_count / total_count * 100)
    and be in [0, 100]. The Job_Match_Score SHALL equal
    round(0.40 * skills_match + 0.35 * responsibility_match + 0.25 * keyword_match)
    with configurable weights.

    **Validates: Requirements 5.2, 5.3, 5.4, 5.5**
    """

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_match_percentages_in_valid_range(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """All match percentages are integers in [0, 100]."""
        jd, structured_data = data
        service = _make_service()

        report, _ = service._compute_job_match(structured_data, jd)
        assume(report is not None)

        assert 0 <= report.keyword_match_percentage <= 100
        assert 0 <= report.skills_match_percentage <= 100
        assert 0 <= report.responsibility_match_percentage <= 100
        assert 0 <= report.overall_job_match_score <= 100

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_overall_score_follows_weighted_formula(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """Overall job match score equals round(w_s*skills + w_r*resp + w_k*kw)."""
        jd, structured_data = data
        config = CVAnalysisConfig()
        service = _make_service(config)

        report, _ = service._compute_job_match(structured_data, jd)
        assume(report is not None)

        expected = round(
            config.jm_skills_weight * report.skills_match_percentage
            + config.jm_responsibility_weight * report.responsibility_match_percentage
            + config.jm_keyword_weight * report.keyword_match_percentage
        )

        assert report.overall_job_match_score == expected, (
            f"Expected {expected}, got {report.overall_job_match_score}. "
            f"skills={report.skills_match_percentage}, "
            f"resp={report.responsibility_match_percentage}, "
            f"kw={report.keyword_match_percentage}"
        )

    @given(
        skills_weight=st.floats(min_value=0.1, max_value=0.6),
        resp_weight=st.floats(min_value=0.1, max_value=0.6),
    )
    @settings(max_examples=100)
    def test_configurable_weights_used_in_formula(
        self,
        skills_weight: float,
        resp_weight: float,
    ):
        """Formula uses configurable weights from CVAnalysisConfig."""
        kw_weight = round(1.0 - skills_weight - resp_weight, 4)
        assume(kw_weight > 0.05)
        assume(abs(skills_weight + resp_weight + kw_weight - 1.0) < 0.001)

        config = CVAnalysisConfig(
            jm_skills_weight=skills_weight,
            jm_responsibility_weight=resp_weight,
            jm_keyword_weight=kw_weight,
        )
        service = _make_service(config)

        jd = _make_jd(
            required_skills=["python", "java"],
            competencies=["leadership"],
            key_responsibilities=["manage team resources"],
        )
        structured_data = {
            "skills": ["python"],
            "experience": ["manage team resources and leadership"],
            "projects": [],
        }

        report, _ = service._compute_job_match(structured_data, jd)
        assert report is not None

        expected = round(
            skills_weight * report.skills_match_percentage
            + resp_weight * report.responsibility_match_percentage
            + kw_weight * report.keyword_match_percentage
        )

        assert report.overall_job_match_score == expected


# --- Property 14 Tests ---


class TestPropertyMissingRequirementsSetComplement:
    """Property 14: Missing requirements is set complement.

    For any JD_Analysis_Result and CV content, the missing_requirements list
    SHALL contain exactly those JD requirements that are not evidenced in
    the CV — i.e., missing = JD_requirements - CV_evidence.

    **Validates: Requirements 5.6**
    """

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_missing_skills_are_unmatched_required_skills(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """Missing skill requirements = required_skills not found in CV."""
        jd, structured_data = data
        assume(len(jd.required_skills) > 0)
        service = _make_service()

        report, _ = service._compute_job_match(structured_data, jd)
        assume(report is not None)

        # Determine which skills the service considers "matched"
        cv_text = " ".join(
            entry for entries in structured_data.values() for entry in entries
        ).lower()
        cv_skills = [s.lower() for s in structured_data.get("skills", [])]
        cv_experience = [e.lower() for e in structured_data.get("experience", [])]
        cv_projects = [p.lower() for p in structured_data.get("projects", [])]

        matched_skills: set[str] = set()
        for skill in jd.required_skills:
            skill_lower = skill.lower()
            if any(skill_lower in s for s in cv_skills):
                matched_skills.add(skill)
            elif any(skill_lower in e for e in cv_experience) or any(
                skill_lower in p for p in cv_projects
            ):
                matched_skills.add(skill)

        expected_missing_skills = set(jd.required_skills) - matched_skills

        actual_missing_skills = {
            r.requirement for r in report.missing_requirements
            if r.requirement_type == "skill"
        }

        assert actual_missing_skills == expected_missing_skills, (
            f"Expected missing skills: {expected_missing_skills}, "
            f"got: {actual_missing_skills}"
        )

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_missing_competencies_are_unmatched_competencies(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """Missing competency requirements = competencies not found in CV text."""
        jd, structured_data = data
        assume(len(jd.competencies) > 0)
        service = _make_service()

        report, _ = service._compute_job_match(structured_data, jd)
        assume(report is not None)

        cv_text = " ".join(
            entry for entries in structured_data.values() for entry in entries
        ).lower()

        matched_comps = {c for c in jd.competencies if c.lower() in cv_text}
        expected_missing_comps = set(jd.competencies) - matched_comps

        actual_missing_comps = {
            r.requirement for r in report.missing_requirements
            if r.requirement_type == "competency"
        }

        assert actual_missing_comps == expected_missing_comps

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_missing_responsibilities_are_unmatched(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """Missing responsibility requirements = responsibilities not matched in experience."""
        jd, structured_data = data
        assume(len(jd.key_responsibilities) > 0)
        service = _make_service()

        report, _ = service._compute_job_match(structured_data, jd)
        assume(report is not None)

        cv_experience = [e.lower() for e in structured_data.get("experience", [])]

        matched_resps: set[str] = set()
        for resp in jd.key_responsibilities:
            resp_words = [w for w in resp.lower().split() if len(w) > 3]
            if resp_words and any(
                any(word in entry for word in resp_words)
                for entry in cv_experience
            ):
                matched_resps.add(resp)

        expected_missing_resps = set(jd.key_responsibilities) - matched_resps

        actual_missing_resps = {
            r.requirement for r in report.missing_requirements
            if r.requirement_type == "responsibility"
        }

        assert actual_missing_resps == expected_missing_resps


# --- Property 15 Tests ---


class TestPropertyNoJDImpliesNoJobMatchOutput:
    """Property 15: No JD implies no job match output.

    For any analysis where no JD_Analysis_Result is provided (or JD contains
    zero skills, zero competencies, and zero responsibilities), the
    Job_Match_Report and Missing_Skills_Analysis SHALL be None/omitted.

    **Validates: Requirements 5.8, 5.9, 6.5**
    """

    @given(
        structured_data=st.fixed_dictionaries({
            "skills": st.lists(st.text(min_size=3, max_size=15, alphabet=st.characters(
                whitelist_categories=("Ll",), max_codepoint=122,
            )), min_size=0, max_size=5),
            "experience": st.lists(st.text(min_size=5, max_size=30, alphabet=st.characters(
                whitelist_categories=("Ll", "Zs"), max_codepoint=122,
            )), min_size=0, max_size=5),
        }),
    )
    @settings(max_examples=100)
    def test_none_jd_returns_none_results(
        self,
        structured_data: dict[str, list[str]],
    ):
        """When jd_analysis_result is None, both outputs are None."""
        service = _make_service()

        report, missing = service._compute_job_match(structured_data, None)

        assert report is None
        assert missing is None

    @given(jd=empty_jd())
    @settings(max_examples=100)
    def test_empty_jd_returns_none_results(self, jd: JDAnalysisResult):
        """When JD has zero skills, zero competencies, zero responsibilities, both are None."""
        service = _make_service()
        structured_data = {
            "skills": ["python", "java"],
            "experience": ["built web applications"],
            "projects": ["open source project"],
        }

        report, missing = service._compute_job_match(structured_data, jd)

        assert report is None
        assert missing is None


# --- Property 16 Tests ---


class TestPropertyMissingSkillImportanceScoringRules:
    """Property 16: Missing skill importance scoring rules.

    For any missing skill item, importance_score SHALL be in {1, 2, 3} and
    importance_confidence SHALL be in [0.0, 1.0]. Skills from required_skills
    SHALL have importance_score 3, skills from competencies SHALL have
    importance_score 2, contextual mentions SHALL have importance_score 1.

    **Validates: Requirements 6.2, 6.3**
    """

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_importance_scores_in_valid_set(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """All missing skill importance_score values are in {1, 2, 3}."""
        jd, structured_data = data
        service = _make_service()

        _, missing_analysis = service._compute_job_match(structured_data, jd)
        assume(missing_analysis is not None)
        assume(len(missing_analysis.missing_skills) > 0)

        for item in missing_analysis.missing_skills:
            assert item.importance_score in {1, 2, 3}, (
                f"importance_score {item.importance_score} not in {{1, 2, 3}} "
                f"for skill '{item.skill_name}'"
            )

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_importance_confidence_in_valid_range(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """All missing skill importance_confidence values are in [0.0, 1.0]."""
        jd, structured_data = data
        service = _make_service()

        _, missing_analysis = service._compute_job_match(structured_data, jd)
        assume(missing_analysis is not None)
        assume(len(missing_analysis.missing_skills) > 0)

        for item in missing_analysis.missing_skills:
            assert 0.0 <= item.importance_confidence <= 1.0, (
                f"importance_confidence {item.importance_confidence} not in [0.0, 1.0] "
                f"for skill '{item.skill_name}'"
            )

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_required_skills_get_importance_3(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """Skills from required_skills that are missing get importance_score 3."""
        jd, structured_data = data
        service = _make_service()

        _, missing_analysis = service._compute_job_match(structured_data, jd)
        assume(missing_analysis is not None)

        required_skill_items = [
            item for item in missing_analysis.missing_skills
            if item.source_in_jd == "required_skills"
        ]

        for item in required_skill_items:
            assert item.importance_score == 3, (
                f"Required skill '{item.skill_name}' has importance_score "
                f"{item.importance_score}, expected 3"
            )

    @given(data=jd_and_cv_data())
    @settings(max_examples=100)
    def test_competencies_get_importance_2(
        self,
        data: tuple[JDAnalysisResult, dict[str, list[str]]],
    ):
        """Skills from competencies that are missing get importance_score 2."""
        jd, structured_data = data
        service = _make_service()

        _, missing_analysis = service._compute_job_match(structured_data, jd)
        assume(missing_analysis is not None)

        competency_items = [
            item for item in missing_analysis.missing_skills
            if item.source_in_jd == "competencies"
        ]

        for item in competency_items:
            assert item.importance_score == 2, (
                f"Competency '{item.skill_name}' has importance_score "
                f"{item.importance_score}, expected 2"
            )
