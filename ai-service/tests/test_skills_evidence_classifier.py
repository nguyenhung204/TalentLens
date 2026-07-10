"""Tests for RuleBasedAnalyzers.classify_skills_evidence."""

from src.cv_analysis.models import EvidenceReference, SkillAssessment, SkillsAnalysisResult
from src.cv_analysis.rule_based import RuleBasedAnalyzers
from src.cv_analysis.skill_graph import SkillNormalizer

_normalizer = SkillNormalizer()


class TestClassifySkillsEvidence:
    """Tests for the classify_skills_evidence static method."""

    def test_skill_in_experience_classified_as_well_evidenced(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Python"],
            experience=["Built REST APIs using Python and Flask"],
            projects=[],
        )
        assert len(result.well_evidenced) == 1
        assert result.well_evidenced[0].skill_name == "Python"
        assert result.well_evidenced[0].classification == "well-evidenced"

    def test_skill_in_projects_classified_as_well_evidenced(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["React"],
            experience=[],
            projects=["Built a React dashboard for analytics"],
        )
        assert len(result.well_evidenced) == 1
        assert result.well_evidenced[0].skill_name == "React"
        assert result.well_evidenced[0].classification == "well-evidenced"

    def test_skill_not_in_any_description_classified_as_unsupported(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Haskell"],
            experience=["Built Python APIs"],
            projects=["React frontend project"],
        )
        assert len(result.unsupported) == 1
        assert result.unsupported[0].skill_name == "Haskell"
        assert result.unsupported[0].classification == "unsupported"

    def test_case_insensitive_matching(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["PYTHON", "javascript"],
            experience=["Used python for scripting", "Frontend work with JavaScript"],
            projects=[],
        )
        assert len(result.well_evidenced) == 2
        assert result.unsupported == []

    def test_implicit_skills_detected_from_descriptions(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Python"],
            experience=["Built microservices with Python and deployed on Docker and Kubernetes"],
            projects=[],
            normalizer=_normalizer,
        )
        implicit_names = {s.skill_name.lower() for s in result.implicit}
        assert "docker" in implicit_names
        assert "kubernetes" in implicit_names

    def test_implicit_skills_not_duplicated_from_explicit(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Docker"],
            experience=["Deployed services using Docker and Kubernetes"],
            projects=[],
            normalizer=_normalizer,
        )
        implicit_names = {s.skill_name.lower() for s in result.implicit}
        # Docker is explicit, should not appear as implicit
        assert "docker" not in implicit_names
        # Kubernetes is implicit
        assert "kubernetes" in implicit_names

    def test_empty_skills_list_derives_all_from_descriptions(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=[],
            experience=["Developed Python backend with Django framework"],
            projects=["Built React Native mobile app"],
            normalizer=_normalizer,
        )
        assert result.well_evidenced == []
        assert result.unsupported == []
        assert len(result.implicit) > 0
        implicit_names = {s.skill_name.lower() for s in result.implicit}
        assert "python" in implicit_names
        assert "django" in implicit_names

    def test_experience_duration_is_none(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Python"],
            experience=["Used Python for data analysis"],
            projects=[],
        )
        assert result.experience_duration is None

    def test_returns_skills_analysis_result_type(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=[], experience=[], projects=[]
        )
        assert isinstance(result, SkillsAnalysisResult)

    def test_well_evidenced_has_sufficient_evidence_status(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Python"],
            experience=["Built services with Python"],
            projects=[],
        )
        assessment = result.well_evidenced[0]
        assert len(assessment.evidence) >= 1
        assert assessment.evidence[0].evidence_status == "sufficient"

    def test_unsupported_has_insufficient_evidence_status(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Rust"],
            experience=["Built services with Python"],
            projects=[],
        )
        assessment = result.unsupported[0]
        assert len(assessment.evidence) >= 1
        assert assessment.evidence[0].evidence_status == "insufficient_evidence"

    def test_evidence_source_text_max_300_characters(self):
        long_description = "x" * 500
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Python"],
            experience=[f"Used Python in {long_description}"],
            projects=[],
        )
        for assessment in result.well_evidenced:
            for ev in assessment.evidence:
                assert len(ev.source_text) <= 300

    def test_multiple_skills_mixed_classification(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Python", "Java", "Go"],
            experience=["Built backend with Python", "Developed Java microservices"],
            projects=[],
        )
        well_names = {s.skill_name for s in result.well_evidenced}
        unsupported_names = {s.skill_name for s in result.unsupported}
        assert well_names == {"Python", "Java"}
        assert unsupported_names == {"Go"}

    def test_skill_found_in_both_experience_and_project(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Python"],
            experience=["Used Python at work"],
            projects=["Python automation tool"],
        )
        assessment = result.well_evidenced[0]
        # Should have evidence from both sources
        assert len(assessment.evidence) == 2

    def test_evidence_type_distinguishes_experience_and_project(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["React"],
            experience=["Built React frontend"],
            projects=["React portfolio site"],
        )
        assessment = result.well_evidenced[0]
        evidence_types = {ev.evidence_type for ev in assessment.evidence}
        assert "experience_entry" in evidence_types
        assert "project_description" in evidence_types

    def test_no_descriptions_all_skills_unsupported(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=["Python", "Java"],
            experience=[],
            projects=[],
        )
        assert len(result.unsupported) == 2
        assert result.well_evidenced == []
        assert result.implicit == []

    def test_empty_everything_returns_empty_result(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills=[], experience=[], projects=[]
        )
        assert result.well_evidenced == []
        assert result.unsupported == []
        assert result.implicit == []
        assert result.experience_duration is None
