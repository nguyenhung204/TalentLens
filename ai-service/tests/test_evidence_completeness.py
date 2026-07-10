"""Tests for CVAnalysisService._ensure_evidence_completeness."""

from unittest.mock import MagicMock

import pytest

from src.cv_analysis.repository import AnalysisRepository
from src.cv_analysis.config import CVAnalysisConfig
from src.cv_analysis.models import (
    AnalysisResult,
    ATSCompatibilityResult,
    ATSWeights,
    CompetencyProfile,
    CVCompletenessReport,
    DomainProficiency,
    EvidenceReference,
    ImprovementSuggestion,
    JobMatchReport,
    JobMatchWeights,
    LayoutEvaluation,
    MissingRequirement,
    QuantifiableAchievementResult,
    ScoringComponent,
    SkillAssessment,
    SkillsAnalysisResult,
    WeaknessItem,
)
from src.cv_analysis.service import CVAnalysisService
from src.cv_analysis.groq_client import GroqLLMClient


@pytest.fixture
def service():
    """Create a CVAnalysisService instance for testing."""
    client = MagicMock(spec=GroqLLMClient)
    repo = AnalysisRepository()
    config = CVAnalysisConfig()
    return CVAnalysisService(client, repo, config)


def _make_minimal_result(**overrides) -> AnalysisResult:
    """Create a minimal AnalysisResult for testing evidence completeness."""
    defaults = dict(
        user_id="user-1",
        file_id="file-1",
        language="en",
        analysis_confidence=0.7,
        ats_compatibility=ATSCompatibilityResult(
            overall_score=70,
            structure_score=70,
            readability_score=70,
            completeness_score=70,
            keyword_coverage_score=70,
            weights=ATSWeights(),
            scoring_breakdown=[
                ScoringComponent(factor="structure", score=70, weight=0.30, weighted_contribution=21.0),
            ],
        ),
        layout_evaluation=LayoutEvaluation(
            quality_rating="good",
            section_ordering_assessment="OK",
            content_density_assessment="OK",
            whitespace_balance_assessment="OK",
            information_hierarchy_assessment="OK",
            missing_sections=[],
            commentary="OK",
        ),
        weakness_report=[],
        improvement_suggestions=[],
        cv_completeness=CVCompletenessReport(
            contact_info=True, summary=True, skills=True,
            experience=True, education=True, projects=True,
            completeness_status="complete", missing_sections=[],
        ),
        quantifiable_achievement=QuantifiableAchievementResult(
            quantifiable_coverage_ratio=50, total_entries=2,
            entries_with_quantifiable=1, flagged_entries=[],
        ),
        skills_analysis=SkillsAnalysisResult(
            well_evidenced=[], unsupported=[], implicit=[],
        ),
        competency_profile=CompetencyProfile(
            primary_domain=None, secondary_domains=[], insufficient_evidence=True,
        ),
        evidence_support=[],
        job_match_report=None,
        missing_skills_analysis=None,
        analysis_duration_ms=100,
        created_at="2024-01-01T00:00:00Z",
    )
    defaults.update(overrides)
    return AnalysisResult(**defaults)


class TestValidateEvidenceType:
    """Tests for evidence_type validation."""

    def test_valid_evidence_type_unchanged(self, service):
        """Valid evidence types are not modified."""
        result = _make_minimal_result(
            evidence_support=[
                EvidenceReference(
                    evidence_type="experience_entry",
                    source_text="Built APIs",
                    conclusion_reference="Backend skill",
                    evidence_status="sufficient",
                )
            ]
        )

        updated = service._ensure_evidence_completeness(result)
        # Should contain the original evidence with unchanged type
        found = [e for e in updated.evidence_support if e.source_text == "Built APIs"]
        assert found[0].evidence_type == "experience_entry"

    def test_invalid_evidence_type_defaults_to_matched_cv_section(self, service):
        """Invalid evidence_type is corrected to 'matched_cv_section'."""
        result = _make_minimal_result(
            evidence_support=[
                EvidenceReference(
                    evidence_type="invalid_type",
                    source_text="Some text",
                    conclusion_reference="Test",
                    evidence_status="sufficient",
                )
            ]
        )

        updated = service._ensure_evidence_completeness(result)
        found = [e for e in updated.evidence_support if e.source_text == "Some text"]
        assert found[0].evidence_type == "matched_cv_section"

    def test_source_text_truncated_to_300_chars(self, service):
        """source_text longer than 300 characters is truncated."""
        long_text = "A" * 500
        result = _make_minimal_result(
            evidence_support=[
                EvidenceReference(
                    evidence_type="experience_entry",
                    source_text=long_text,
                    conclusion_reference="Test",
                    evidence_status="sufficient",
                )
            ]
        )

        updated = service._ensure_evidence_completeness(result)
        found = [e for e in updated.evidence_support if e.conclusion_reference == "Test"]
        assert len(found[0].source_text) == 300


class TestSkillAssessmentEvidence:
    """Tests for skill assessment evidence completeness."""

    def test_well_evidenced_skill_with_evidence_kept(self, service):
        """Well-evidenced skills with existing evidence are preserved."""
        result = _make_minimal_result(
            skills_analysis=SkillsAnalysisResult(
                well_evidenced=[
                    SkillAssessment(
                        skill_name="Python",
                        classification="well-evidenced",
                        evidence=[
                            EvidenceReference(
                                evidence_type="experience_entry",
                                source_text="Used Python for 5 years",
                                conclusion_reference="Python proficiency",
                                evidence_status="sufficient",
                            )
                        ],
                    )
                ],
                unsupported=[],
                implicit=[],
            )
        )

        updated = service._ensure_evidence_completeness(result)
        # Evidence from skills should be in the evidence_support list
        skill_refs = [e for e in updated.evidence_support if "Python" in e.conclusion_reference or "Python" in e.source_text]
        assert len(skill_refs) >= 1

    def test_well_evidenced_skill_without_evidence_gets_one(self, service):
        """Well-evidenced skill missing evidence gets a placeholder."""
        result = _make_minimal_result(
            skills_analysis=SkillsAnalysisResult(
                well_evidenced=[
                    SkillAssessment(
                        skill_name="Docker",
                        classification="well-evidenced",
                        evidence=[],
                    )
                ],
                unsupported=[],
                implicit=[],
            )
        )

        updated = service._ensure_evidence_completeness(result)
        # Should have added evidence to the assessment
        docker_assessment = updated.skills_analysis.well_evidenced[0]
        assert len(docker_assessment.evidence) >= 1
        assert docker_assessment.evidence[0].evidence_status == "insufficient_evidence"

    def test_unsupported_skill_gets_insufficient_evidence(self, service):
        """Unsupported skills get an evidence reference with 'insufficient_evidence' status."""
        result = _make_minimal_result(
            skills_analysis=SkillsAnalysisResult(
                well_evidenced=[],
                unsupported=[
                    SkillAssessment(
                        skill_name="Rust",
                        classification="unsupported",
                        evidence=[],
                    )
                ],
                implicit=[],
            )
        )

        updated = service._ensure_evidence_completeness(result)
        rust_assessment = updated.skills_analysis.unsupported[0]
        assert len(rust_assessment.evidence) >= 1
        has_insufficient = any(
            ref.evidence_status == "insufficient_evidence"
            for ref in rust_assessment.evidence
        )
        assert has_insufficient

    def test_implicit_skill_without_evidence_gets_one(self, service):
        """Implicit skills missing evidence get a placeholder."""
        result = _make_minimal_result(
            skills_analysis=SkillsAnalysisResult(
                well_evidenced=[],
                unsupported=[],
                implicit=[
                    SkillAssessment(
                        skill_name="Leadership",
                        classification="implicit",
                        evidence=[],
                    )
                ],
            )
        )

        updated = service._ensure_evidence_completeness(result)
        assessment = updated.skills_analysis.implicit[0]
        assert len(assessment.evidence) >= 1
        assert assessment.evidence[0].evidence_type == "experience_entry"


class TestWeaknessEvidence:
    """Tests for weakness evidence completeness."""

    def test_weakness_with_empty_source_text_marked_insufficient(self, service):
        """Weakness with empty source_text in evidence is marked insufficient."""
        result = _make_minimal_result(
            weakness_report=[
                WeaknessItem(
                    weakness_type="vague_description",
                    severity="major",
                    description="Vague entry",
                    affected_section="Experience",
                    evidence=EvidenceReference(
                        evidence_type="experience_entry",
                        source_text="",
                        conclusion_reference="Weakness evidence",
                        evidence_status="sufficient",
                    ),
                )
            ]
        )

        updated = service._ensure_evidence_completeness(result)
        weakness_evidence = updated.weakness_report[0].evidence
        assert weakness_evidence.evidence_status == "insufficient_evidence"

    def test_weakness_with_valid_evidence_not_changed(self, service):
        """Weakness with valid evidence keeps its status."""
        result = _make_minimal_result(
            weakness_report=[
                WeaknessItem(
                    weakness_type="employment_gap",
                    severity="major",
                    description="Gap detected",
                    affected_section="Experience",
                    evidence=EvidenceReference(
                        evidence_type="experience_entry",
                        source_text="Gap: Jan 2020 to Aug 2020",
                        conclusion_reference="Gap evidence",
                        evidence_status="sufficient",
                    ),
                )
            ]
        )

        updated = service._ensure_evidence_completeness(result)
        weakness_evidence = updated.weakness_report[0].evidence
        assert weakness_evidence.evidence_status == "sufficient"

    def test_weakness_with_invalid_evidence_type_fixed(self, service):
        """Weakness evidence with invalid type gets corrected."""
        result = _make_minimal_result(
            weakness_report=[
                WeaknessItem(
                    weakness_type="missing_contact",
                    severity="critical",
                    description="No email",
                    affected_section="Contact",
                    evidence=EvidenceReference(
                        evidence_type="bogus_type",
                        source_text="Contact section",
                        conclusion_reference="Missing contact",
                        evidence_status="sufficient",
                    ),
                )
            ]
        )

        updated = service._ensure_evidence_completeness(result)
        assert updated.weakness_report[0].evidence.evidence_type == "matched_cv_section"


class TestCompetencyProfileEvidence:
    """Tests for competency profile evidence completeness."""

    def test_domain_without_evidence_gets_low_confidence(self, service):
        """Domain proficiency without evidence gets confidence < 0.5."""
        result = _make_minimal_result(
            competency_profile=CompetencyProfile(
                primary_domain=DomainProficiency(
                    domain="Backend",
                    proficiency_level="advanced",
                    confidence_score=0.85,
                    evidence=[],
                ),
                secondary_domains=[],
                insufficient_evidence=False,
            )
        )

        updated = service._ensure_evidence_completeness(result)
        primary = updated.competency_profile.primary_domain
        assert primary.confidence_score < 0.5
        assert len(primary.evidence) >= 1
        assert primary.evidence[0].evidence_status == "insufficient_evidence"

    def test_domain_with_evidence_keeps_confidence(self, service):
        """Domain proficiency with evidence retains its confidence."""
        result = _make_minimal_result(
            competency_profile=CompetencyProfile(
                primary_domain=DomainProficiency(
                    domain="Frontend",
                    proficiency_level="intermediate",
                    confidence_score=0.7,
                    evidence=[
                        EvidenceReference(
                            evidence_type="project_description",
                            source_text="Built React dashboard",
                            conclusion_reference="Frontend proficiency",
                            evidence_status="sufficient",
                        )
                    ],
                ),
                secondary_domains=[],
                insufficient_evidence=False,
            )
        )

        updated = service._ensure_evidence_completeness(result)
        assert updated.competency_profile.primary_domain.confidence_score == 0.7

    def test_secondary_domain_without_evidence_gets_low_confidence(self, service):
        """Secondary domain without evidence gets confidence < 0.5."""
        result = _make_minimal_result(
            competency_profile=CompetencyProfile(
                primary_domain=DomainProficiency(
                    domain="Backend",
                    proficiency_level="advanced",
                    confidence_score=0.9,
                    evidence=[
                        EvidenceReference(
                            evidence_type="experience_entry",
                            source_text="5 years backend",
                            conclusion_reference="Backend",
                            evidence_status="sufficient",
                        )
                    ],
                ),
                secondary_domains=[
                    DomainProficiency(
                        domain="DevOps",
                        proficiency_level="beginner",
                        confidence_score=0.75,
                        evidence=[],
                    )
                ],
                insufficient_evidence=False,
            )
        )

        updated = service._ensure_evidence_completeness(result)
        devops = updated.competency_profile.secondary_domains[0]
        assert devops.confidence_score < 0.5
        assert len(devops.evidence) >= 1


class TestMissingRequirementsEvidence:
    """Tests for missing requirements evidence generation."""

    def test_missing_requirements_get_evidence_references(self, service):
        """Each missing requirement gets an evidence reference in evidence_support."""
        result = _make_minimal_result(
            job_match_report=JobMatchReport(
                keyword_match_percentage=50,
                skills_match_percentage=40,
                responsibility_match_percentage=30,
                overall_job_match_score=40,
                weights=JobMatchWeights(),
                missing_requirements=[
                    MissingRequirement(
                        requirement="Kubernetes",
                        requirement_type="skill",
                        evidence_sought="Evidence of Kubernetes in skills or experience",
                    ),
                    MissingRequirement(
                        requirement="Team leadership",
                        requirement_type="competency",
                        evidence_sought="Demonstration of team leadership",
                    ),
                ],
            )
        )

        updated = service._ensure_evidence_completeness(result)
        # Should have evidence refs for both missing requirements
        missing_refs = [
            e for e in updated.evidence_support
            if e.evidence_status == "insufficient_evidence"
            and "not found in CV" in e.conclusion_reference
        ]
        assert len(missing_refs) == 2

    def test_no_job_match_report_no_missing_evidence(self, service):
        """Without job_match_report, no missing requirement evidence is added."""
        result = _make_minimal_result(job_match_report=None)

        updated = service._ensure_evidence_completeness(result)
        missing_refs = [
            e for e in updated.evidence_support
            if "not found in CV" in e.conclusion_reference
        ]
        assert len(missing_refs) == 0


class TestEvidenceAggregation:
    """Tests for collecting all evidence into evidence_support."""

    def test_all_evidence_aggregated(self, service):
        """Evidence from skills, weaknesses, and profile are all collected."""
        result = _make_minimal_result(
            skills_analysis=SkillsAnalysisResult(
                well_evidenced=[
                    SkillAssessment(
                        skill_name="Python",
                        classification="well-evidenced",
                        evidence=[
                            EvidenceReference(
                                evidence_type="experience_entry",
                                source_text="Python experience",
                                conclusion_reference="Python",
                                evidence_status="sufficient",
                            )
                        ],
                    )
                ],
                unsupported=[],
                implicit=[],
            ),
            weakness_report=[
                WeaknessItem(
                    weakness_type="vague_description",
                    severity="minor",
                    description="Vague",
                    affected_section="Experience",
                    evidence=EvidenceReference(
                        evidence_type="experience_entry",
                        source_text="Worked on things",
                        conclusion_reference="Vague weakness",
                        evidence_status="sufficient",
                    ),
                )
            ],
            competency_profile=CompetencyProfile(
                primary_domain=DomainProficiency(
                    domain="Backend",
                    proficiency_level="advanced",
                    confidence_score=0.8,
                    evidence=[
                        EvidenceReference(
                            evidence_type="project_description",
                            source_text="Built microservices",
                            conclusion_reference="Backend domain",
                            evidence_status="sufficient",
                        )
                    ],
                ),
                secondary_domains=[],
                insufficient_evidence=False,
            ),
            evidence_support=[
                EvidenceReference(
                    evidence_type="matched_keyword",
                    source_text="keyword match",
                    conclusion_reference="LLM evidence",
                    evidence_status="sufficient",
                )
            ],
        )

        updated = service._ensure_evidence_completeness(result)
        # Should contain: 1 original + 1 skill + 1 weakness + 1 domain = 4
        assert len(updated.evidence_support) == 4

    def test_evidence_types_all_valid_after_processing(self, service):
        """All evidence_type values in final result are from the valid set."""
        valid_types = {
            "matched_cv_section", "project_description", "experience_entry",
            "matched_keyword", "education_entry", "skill_listing",
        }

        result = _make_minimal_result(
            evidence_support=[
                EvidenceReference(
                    evidence_type="wrong_type",
                    source_text="data",
                    conclusion_reference="ref",
                    evidence_status="sufficient",
                )
            ],
            skills_analysis=SkillsAnalysisResult(
                well_evidenced=[],
                unsupported=[
                    SkillAssessment(
                        skill_name="Go",
                        classification="unsupported",
                        evidence=[],
                    )
                ],
                implicit=[],
            ),
        )

        updated = service._ensure_evidence_completeness(result)
        for ref in updated.evidence_support:
            assert ref.evidence_type in valid_types

    def test_source_text_never_exceeds_300(self, service):
        """No source_text in final evidence exceeds 300 characters."""
        long_text = "X" * 400
        result = _make_minimal_result(
            weakness_report=[
                WeaknessItem(
                    weakness_type="vague_description",
                    severity="minor",
                    description="Test",
                    affected_section="Experience",
                    evidence=EvidenceReference(
                        evidence_type="experience_entry",
                        source_text=long_text,
                        conclusion_reference="Test",
                        evidence_status="sufficient",
                    ),
                )
            ],
        )

        updated = service._ensure_evidence_completeness(result)
        for ref in updated.evidence_support:
            assert len(ref.source_text) <= 300
