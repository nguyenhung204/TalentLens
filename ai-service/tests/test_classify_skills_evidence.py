"""Tests for RuleBasedAnalyzers.classify_skills_evidence method."""

from src.cv_analysis.models import EvidenceReference, SkillAssessment, SkillsAnalysisResult
from src.cv_analysis.rule_based import RuleBasedAnalyzers
from src.cv_analysis.skill_graph import SkillNormalizer

_normalizer = SkillNormalizer()


class TestClassifySkillsEvidence:
    """Tests for the classify_skills_evidence static method."""

    def test_returns_skills_analysis_result_type(self):
        result = RuleBasedAnalyzers.classify_skills_evidence(["Python"], [], [])
        assert isinstance(result, SkillsAnalysisResult)

    def test_well_evidenced_skill_in_experience(self):
        """Skill in skills list AND mentioned in experience → well-evidenced."""
        skills = ["Python"]
        experience = ["Built REST API using Python and Flask"]
        projects = []

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.well_evidenced) == 1
        assert result.well_evidenced[0].skill_name == "Python"
        assert result.well_evidenced[0].classification == "well-evidenced"
        assert len(result.unsupported) == 0

    def test_well_evidenced_skill_in_projects(self):
        """Skill in skills list AND mentioned in projects → well-evidenced."""
        skills = ["React"]
        experience = []
        projects = ["Built dashboard with React and TypeScript"]

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.well_evidenced) == 1
        assert result.well_evidenced[0].skill_name == "React"
        assert result.well_evidenced[0].classification == "well-evidenced"

    def test_unsupported_skill_not_in_descriptions(self):
        """Skill in skills list but NOT in experience/projects → unsupported."""
        skills = ["Kubernetes"]
        experience = ["Built web apps with Python"]
        projects = ["React dashboard project"]

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.unsupported) == 1
        assert result.unsupported[0].skill_name == "Kubernetes"
        assert result.unsupported[0].classification == "unsupported"
        assert len(result.well_evidenced) == 0

    def test_implicit_skill_in_experience_not_in_skills_list(self):
        """Skill demonstrated in experience but NOT listed in skills → implicit."""
        skills = ["Java"]
        experience = ["Deployed microservices using Docker and Kubernetes"]
        projects = []

        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills, experience, projects, normalizer=_normalizer
        )

        # Docker and kubernetes should be implicit
        implicit_names = {s.skill_name.lower() for s in result.implicit}
        assert "docker" in implicit_names
        assert "kubernetes" in implicit_names

    def test_case_insensitive_matching(self):
        """Cross-reference uses case-insensitive matching."""
        skills = ["python"]
        experience = ["Built REST API using PYTHON and Flask"]
        projects = []

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.well_evidenced) == 1
        assert result.well_evidenced[0].skill_name == "python"

    def test_empty_skills_list_all_implicit(self):
        """No skills section → derive all skills from experience/projects as implicit."""
        skills = []
        experience = ["Built REST API using Python and Flask"]
        projects = ["Dashboard with React and TypeScript"]

        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills, experience, projects, normalizer=_normalizer
        )

        assert len(result.well_evidenced) == 0
        assert len(result.unsupported) == 0
        assert len(result.implicit) > 0
        # All derived skills should be classified as implicit
        for skill in result.implicit:
            assert skill.classification == "implicit"

    def test_experience_duration_is_none(self):
        """experience_duration should be None (calculated elsewhere)."""
        result = RuleBasedAnalyzers.classify_skills_evidence(
            ["Python"], ["Used Python daily"], []
        )
        assert result.experience_duration is None

    def test_evidence_references_for_well_evidenced(self):
        """Well-evidenced skills include EvidenceReference with source text."""
        skills = ["Python"]
        experience = ["Built REST API using Python and Flask at Acme Corp"]
        projects = []

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.well_evidenced) == 1
        evidence = result.well_evidenced[0].evidence
        assert len(evidence) >= 1
        assert isinstance(evidence[0], EvidenceReference)
        assert evidence[0].evidence_type == "experience_entry"
        assert evidence[0].evidence_status == "sufficient"
        assert "Python" in evidence[0].conclusion_reference

    def test_evidence_references_for_unsupported(self):
        """Unsupported skills include evidence with insufficient status."""
        skills = ["GraphQL"]
        experience = ["Built REST API with Python"]
        projects = []

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.unsupported) == 1
        evidence = result.unsupported[0].evidence
        assert len(evidence) >= 1
        assert evidence[0].evidence_status == "insufficient_evidence"

    def test_evidence_type_project_description(self):
        """Evidence from projects gets type 'project_description'."""
        skills = ["React"]
        experience = []
        projects = ["Built dashboard with React"]

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.well_evidenced) == 1
        evidence = result.well_evidenced[0].evidence
        assert evidence[0].evidence_type == "project_description"

    def test_multiple_skills_mixed_classification(self):
        """Skills can be split across all three categories."""
        skills = ["Python", "Java", "Rust"]
        experience = ["Built services with Python and deployed on AWS"]
        projects = ["Contributed to Java open source project"]

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        well_evidenced_names = {s.skill_name for s in result.well_evidenced}
        unsupported_names = {s.skill_name for s in result.unsupported}

        assert "Python" in well_evidenced_names
        assert "Java" in well_evidenced_names
        assert "Rust" in unsupported_names

    def test_skill_matched_in_both_experience_and_projects(self):
        """Skill found in both experience and projects → well-evidenced with multiple evidence."""
        skills = ["Docker"]
        experience = ["Deployed Docker containers in production"]
        projects = ["Docker-based CI/CD pipeline"]

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.well_evidenced) == 1
        # Should have evidence from both sources
        assert len(result.well_evidenced[0].evidence) == 2

    def test_empty_experience_and_projects(self):
        """All skills are unsupported when no descriptions available."""
        skills = ["Python", "Java"]
        experience = []
        projects = []

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects)

        assert len(result.well_evidenced) == 0
        assert len(result.unsupported) == 2
        assert len(result.implicit) == 0

    def test_all_empty_inputs(self):
        """All empty → no skills in any category."""
        result = RuleBasedAnalyzers.classify_skills_evidence([], [], [])

        assert len(result.well_evidenced) == 0
        assert len(result.unsupported) == 0
        assert len(result.implicit) == 0

    def test_source_text_truncated_to_300_chars(self):
        """Evidence source_text should be at most 300 characters."""
        long_desc = "A" * 500 + " Python " + "B" * 500
        skills = ["Python"]
        experience = [long_desc]

        result = RuleBasedAnalyzers.classify_skills_evidence(skills, experience, [])

        for assessment in result.well_evidenced:
            for ev in assessment.evidence:
                assert len(ev.source_text) <= 300

    def test_implicit_skills_have_evidence(self):
        """Implicit skills include evidence showing where the skill was found."""
        skills = ["Java"]
        experience = ["Built containerized services with Docker and Kubernetes"]

        result = RuleBasedAnalyzers.classify_skills_evidence(
            skills, experience, [], normalizer=_normalizer
        )

        for skill in result.implicit:
            assert len(skill.evidence) >= 1
            assert skill.evidence[0].evidence_type == "experience_entry"
            assert skill.evidence[0].evidence_status == "sufficient"
