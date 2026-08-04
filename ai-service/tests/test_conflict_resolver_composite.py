"""Tests for Rule 1b: Composite skills resolution via SkillNormalizer graph traversal."""

from unittest.mock import patch, MagicMock

import pytest

from src.cv_analysis.analyzers.models import (
    SkillClassification,
    SkillsResult,
    SummaryResult,
    WeaknessCode,
    WeaknessItem,
)
from src.cv_analysis.preprocessing.models import PreprocessedCV
from src.cv_analysis.skill_graph.models import Skill
from src.cv_analysis.validation_v2.conflict_resolver import cross_validate


@pytest.fixture
def mock_normalizer():
    """Mock SkillNormalizer to avoid DB dependency."""
    with patch(
        "src.cv_analysis.skill_graph.SkillNormalizer"
    ) as mock_cls:
        normalizer = MagicMock()
        # Default: normalize returns None, no parents/related
        normalizer.normalize.return_value = None
        normalizer.get_parent_skills.return_value = []
        normalizer.get_related.return_value = []
        normalizer.get_child_skills.return_value = []
        normalizer.search_terms.return_value = []
        normalizer.get_skill.return_value = None
        mock_cls.return_value = normalizer
        yield normalizer


@pytest.fixture
def minimal_inputs():
    """Minimal valid inputs for cross_validate."""
    preprocessed = PreprocessedCV(
        language="en",
        target_role="Software Engineer",
        skills=[],
    )
    summary = SummaryResult(cv_type="EXPERIENCE_BASED", quality_rating="good")
    return {
        "preprocessed": preprocessed,
        "cv_type": "EXPERIENCE_BASED",
        "summary": summary,
        "experience": [],
        "projects": [],
    }


def test_parent_skill_removed_from_unsupported_when_child_evidenced(
    mock_normalizer, minimal_inputs
):
    """Parent skill (CI/CD) removed from unsupported when child (GitLab CI) is well_evidenced."""
    # Configure normalizer graph: GitLab CI -> parent -> CI/CD
    mock_normalizer.normalize.side_effect = lambda s: {
        "gitlab ci": "gitlab-ci",
    }.get(s.lower().strip() if s else "")

    mock_normalizer.get_parent_skills.side_effect = lambda sid: {
        "gitlab-ci": ["ci-cd"],
    }.get(sid, [])

    ci_cd_skill = Skill(
        id="ci-cd",
        name="CI/CD",
        synonyms=["ci/cd", "continuous integration"],
        domain="DevOps",
        parent_skills=[],
        child_skills=["gitlab-ci", "github-actions"],
        related_skills=[],
        category="concept",
    )
    mock_normalizer.get_skill.side_effect = lambda sid: {
        "ci-cd": ci_cd_skill,
    }.get(sid)

    mock_normalizer.get_related.return_value = []
    mock_normalizer.get_child_skills.return_value = []
    mock_normalizer.search_terms.return_value = []

    skills = SkillsResult(
        well_evidenced=[
            SkillClassification(
                skill_name="GitLab CI",
                status="well_evidenced",
                evidence_text="Set up GitLab CI pipelines for automated testing",
            )
        ],
        unsupported=[
            SkillClassification(
                skill_name="CI/CD",
                status="unsupported",
            )
        ],
    )

    _, resolved_skills = cross_validate(skills=skills, **minimal_inputs)

    unsupported_names = [s.skill_name.lower() for s in resolved_skills.unsupported]
    assert "ci/cd" not in unsupported_names


def test_parent_skill_removed_from_unsupported_when_child_of_parent_evidenced(
    mock_normalizer, minimal_inputs
):
    """Parent concept (relational database) removed when child (PostgreSQL) is evidenced."""
    mock_normalizer.normalize.side_effect = lambda s: {
        "postgresql": "postgresql",
        "relational database": "relational-db",
    }.get(s.lower().strip() if s else "")

    mock_normalizer.get_parent_skills.side_effect = lambda sid: {
        "postgresql": ["relational-db"],
    }.get(sid, [])

    relational_db_skill = Skill(
        id="relational-db",
        name="relational database",
        synonyms=["rdbms", "relational database"],
        domain="Backend",
        parent_skills=[],
        child_skills=["postgresql", "mysql"],
        related_skills=[],
        category="concept",
    )
    mock_normalizer.get_related.return_value = []
    mock_normalizer.get_child_skills.return_value = []
    mock_normalizer.search_terms.return_value = []
    mock_normalizer.get_skill.side_effect = lambda sid: {
        "relational-db": relational_db_skill,
    }.get(sid)

    skills = SkillsResult(
        well_evidenced=[
            SkillClassification(
                skill_name="PostgreSQL",
                status="well_evidenced",
                evidence_text="Managed PostgreSQL clusters in production",
            )
        ],
        unsupported=[
            SkillClassification(
                skill_name="relational database",
                status="unsupported",
            )
        ],
    )

    _, resolved_skills = cross_validate(skills=skills, **minimal_inputs)

    unsupported_names = [s.skill_name.lower() for s in resolved_skills.unsupported]
    assert "relational database" not in unsupported_names


def test_related_skill_stays_unsupported_without_parent_link(
    mock_normalizer, minimal_inputs
):
    """Related-only edges must NOT clear unsupported (narrow implication)."""
    mock_normalizer.normalize.side_effect = lambda s: {
        "postgresql": "postgresql",
        "redis": "redis",
    }.get(s.lower().strip() if s else "")

    mock_normalizer.get_parent_skills.return_value = []
    mock_normalizer.get_related.side_effect = lambda sid: {
        "postgresql": ["redis"],
    }.get(sid, [])
    mock_normalizer.get_child_skills.return_value = []
    mock_normalizer.search_terms.return_value = []
    mock_normalizer.get_skill.return_value = None

    skills = SkillsResult(
        well_evidenced=[
            SkillClassification(
                skill_name="PostgreSQL",
                status="well_evidenced",
                evidence_text="Managed PostgreSQL clusters in production",
            )
        ],
        unsupported=[
            SkillClassification(
                skill_name="Redis",
                status="unsupported",
            )
        ],
    )

    _, resolved_skills = cross_validate(skills=skills, **minimal_inputs)

    unsupported_names = [s.skill_name.lower() for s in resolved_skills.unsupported]
    assert "redis" in unsupported_names


def test_unrelated_skill_stays_in_unsupported(mock_normalizer, minimal_inputs):
    """Skills with no graph relationship remain in unsupported."""
    # Python is evidenced but has no relation to Rust
    mock_normalizer.normalize.side_effect = lambda s: {
        "python": "python",
    }.get(s.lower().strip() if s else "")

    mock_normalizer.get_parent_skills.return_value = []
    mock_normalizer.get_related.return_value = []
    mock_normalizer.get_skill.return_value = None

    skills = SkillsResult(
        well_evidenced=[
            SkillClassification(
                skill_name="Python",
                status="well_evidenced",
                evidence_text="Built microservices in Python",
            )
        ],
        unsupported=[
            SkillClassification(
                skill_name="Rust",
                status="unsupported",
            )
        ],
    )

    _, resolved_skills = cross_validate(skills=skills, **minimal_inputs)

    unsupported_names = [s.skill_name.lower() for s in resolved_skills.unsupported]
    assert "rust" in unsupported_names


def test_weakness_skill_without_evidence_dropped_for_parent_skill(
    mock_normalizer, minimal_inputs
):
    """SKILL_WITHOUT_EVIDENCE weakness dropped when child skill proves parent via graph."""
    # GitLab CI evidenced -> CI/CD parent resolved -> weakness for CI/CD dropped
    mock_normalizer.normalize.side_effect = lambda s: {
        "gitlab ci": "gitlab-ci",
    }.get(s.lower().strip() if s else "")

    mock_normalizer.get_parent_skills.side_effect = lambda sid: {
        "gitlab-ci": ["ci-cd"],
    }.get(sid, [])

    ci_cd_skill = Skill(
        id="ci-cd",
        name="CI/CD",
        synonyms=["ci/cd"],
        domain="DevOps",
        parent_skills=[],
        child_skills=["gitlab-ci"],
        related_skills=[],
        category="concept",
    )
    mock_normalizer.get_skill.side_effect = lambda sid: {
        "ci-cd": ci_cd_skill,
    }.get(sid)

    mock_normalizer.get_related.return_value = []

    # Add a SKILL_WITHOUT_EVIDENCE weakness for CI/CD to the summary
    weakness = WeaknessItem(
        code=WeaknessCode.SKILL_WITHOUT_EVIDENCE,
        entry_id="skills",
        original_text="CI/CD",
        suggestion="Provide evidence for CI/CD experience",
    )
    summary = minimal_inputs["summary"]
    summary.weaknesses = [weakness]

    skills = SkillsResult(
        well_evidenced=[
            SkillClassification(
                skill_name="GitLab CI",
                status="well_evidenced",
                evidence_text="Configured GitLab CI for deployment pipelines",
            )
        ],
        unsupported=[],
    )

    resolved_weaknesses, _ = cross_validate(skills=skills, **minimal_inputs)

    # The CI/CD weakness should be dropped since GitLab CI implies CI/CD
    weakness_texts = [w.original_text.lower() for w in resolved_weaknesses]
    assert "ci/cd" not in weakness_texts
