"""Tests for Rule 1a: Direct skill deduplication in conflict_resolver."""

from unittest.mock import patch, MagicMock

import pytest

from src.cv_analysis.analyzers.models import (
    SkillClassification,
    SkillsResult,
    SummaryResult,
    SectionAnalysis,
)
from src.cv_analysis.preprocessing.models import PreprocessedCV
from src.cv_analysis.validation_v2.conflict_resolver import cross_validate


@pytest.fixture
def mock_normalizer():
    """Mock SkillNormalizer to avoid DB dependency."""
    with patch(
        "src.cv_analysis.skill_graph.SkillNormalizer"
    ) as mock_cls:
        normalizer = MagicMock()
        normalizer.normalize.return_value = None
        normalizer.get_parent_skills.return_value = []
        normalizer.get_related.return_value = []
        normalizer.get_child_skills.return_value = []
        normalizer.search_terms.return_value = []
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


def test_direct_dedup_removes_firewalld_from_unsupported(
    mock_normalizer, minimal_inputs
):
    """Skill in well_evidenced must not appear in unsupported (P2 AC)."""
    skills = SkillsResult(
        well_evidenced=[
            SkillClassification(
                skill_name="firewalld",
                status="well_evidenced",
                evidence_text="Configured firewalld rules for production servers",
            )
        ],
        unsupported=[
            SkillClassification(
                skill_name="firewalld",
                status="unsupported",
            )
        ],
    )

    _, resolved_skills = cross_validate(skills=skills, **minimal_inputs)

    # firewalld must be gone from unsupported
    unsupported_names = [s.skill_name.lower() for s in resolved_skills.unsupported]
    assert "firewalld" not in unsupported_names

    # firewalld must remain in well_evidenced
    evidenced_names = [s.skill_name.lower() for s in resolved_skills.well_evidenced]
    assert "firewalld" in evidenced_names


def test_direct_dedup_case_insensitive(mock_normalizer, minimal_inputs):
    """Dedup works regardless of casing differences."""
    skills = SkillsResult(
        well_evidenced=[
            SkillClassification(
                skill_name="Docker",
                status="well_evidenced",
                evidence_text="Deployed with Docker containers",
            )
        ],
        unsupported=[
            SkillClassification(
                skill_name="docker",
                status="unsupported",
            )
        ],
    )

    _, resolved_skills = cross_validate(skills=skills, **minimal_inputs)

    unsupported_names = [s.skill_name.lower() for s in resolved_skills.unsupported]
    assert "docker" not in unsupported_names


def test_direct_dedup_keeps_unrelated_unsupported(mock_normalizer, minimal_inputs):
    """Skills NOT in well_evidenced remain in unsupported."""
    skills = SkillsResult(
        well_evidenced=[
            SkillClassification(
                skill_name="Python",
                status="well_evidenced",
                evidence_text="Built services in Python",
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
