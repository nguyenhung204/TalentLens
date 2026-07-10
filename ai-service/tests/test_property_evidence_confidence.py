"""Property-based tests for evidence and confidence (Properties 18, 24, 25).

Validates: Requirements 7.3, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6
"""

from __future__ import annotations

from unittest.mock import MagicMock

from hypothesis import given, settings, assume
from hypothesis import strategies as st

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
    LayoutEvaluation,
    MissingRequirement,
    JobMatchReport,
    JobMatchWeights,
    QuantifiableAchievementResult,
    ScoringComponent,
    SkillAssessment,
    SkillsAnalysisResult,
    WeaknessItem,
)
from src.cv_analysis.service import CVAnalysisService
from src.cv_analysis.rule_based import RuleBasedAnalyzers


# --- Helpers ---


def _make_service(config: CVAnalysisConfig | None = None) -> CVAnalysisService:
    """Create a CVAnalysisService with mocked dependencies for unit testing."""
    groq_client = MagicMock()
    analysis_repository = MagicMock()
    cfg = config or CVAnalysisConfig()
    return CVAnalysisService(groq_client, analysis_repository, cfg)


_VALID_EVIDENCE_TYPES = [
    "matched_cv_section",
    "project_description",
    "experience_entry",
    "matched_keyword",
    "education_entry",
    "skill_listing",
]

_VALID_DOMAINS = [
    "Backend", "Frontend", "DevOps", "Cloud", "Data Engineering",
    "Machine Learning", "Mobile", "Security", "QA", "Management",
]

_VALID_PROFICIENCY_LEVELS = ["beginner", "intermediate", "advanced", "expert"]


# --- Strategies ---


@st.composite
def experience_entry_without_quantifiable(draw: st.DrawFn) -> str:
    """Generate experience entries that lack quantifiable data (no numbers/metrics)."""
    verbs = ["Managed", "Developed", "Led", "Created", "Implemented", "Designed", "Built"]
    objects = [
        "a web application for internal use",
        "the backend infrastructure for the platform",
        "team collaboration tools and workflows",
        "new features for the customer portal",
        "database migration scripts for the project",
        "automated testing frameworks for the team",
        "user interface components for the dashboard",
    ]
    verb = draw(st.sampled_from(verbs))
    obj = draw(st.sampled_from(objects))
    extra = draw(st.text(min_size=5, max_size=40, alphabet=st.characters(
        whitelist_categories=("L", "Zs"), max_codepoint=127,
    )))
    return f"{verb} {obj} with {extra}"


@st.composite
def evidence_reference(draw: st.DrawFn) -> EvidenceReference:
    """Generate a valid EvidenceReference."""
    evidence_type = draw(st.sampled_from(_VALID_EVIDENCE_TYPES))
    source_text = draw(st.text(min_size=1, max_size=300, alphabet=st.characters(
        whitelist_categories=("L", "Zs", "Nd"), max_codepoint=127,
    )))
    conclusion_reference = draw(st.text(min_size=5, max_size=100, alphabet=st.characters(
        whitelist_categories=("L", "Zs", "Nd"), max_codepoint=127,
    )))
    evidence_status = draw(st.sampled_from(["sufficient", "insufficient_evidence"]))
    return EvidenceReference(
        evidence_type=evidence_type,
        source_text=source_text,
        conclusion_reference=conclusion_reference,
        evidence_status=evidence_status,
    )


@st.composite
def skill_assessment(draw: st.DrawFn, classification: str = "well-evidenced") -> SkillAssessment:
    """Generate a SkillAssessment with given classification."""
    skill_name = draw(st.text(min_size=2, max_size=30, alphabet=st.characters(
        whitelist_categories=("L", "Nd"), max_codepoint=127,
    )))
    evidence_list = draw(st.lists(evidence_reference(), min_size=0, max_size=3))
    return SkillAssessment(
        skill_name=skill_name,
        classification=classification,
        evidence=evidence_list,
    )


@st.composite
def weakness_item(draw: st.DrawFn) -> WeaknessItem:
    """Generate a WeaknessItem with evidence."""
    weakness_type = draw(st.sampled_from([
        "vague_description", "employment_gap", "missing_contact",
        "inconsistent_dates", "unsupported_skill",
    ]))
    severity = draw(st.sampled_from(["critical", "major", "minor"]))
    description = draw(st.text(min_size=10, max_size=80, alphabet=st.characters(
        whitelist_categories=("L", "Zs", "Nd"), max_codepoint=127,
    )))
    section = draw(st.sampled_from(["Summary", "Skills", "Experience", "Education", "Contact"]))
    ev = draw(evidence_reference())
    return WeaknessItem(
        weakness_type=weakness_type,
        severity=severity,
        description=description,
        affected_section=section,
        evidence=ev,
    )


@st.composite
def domain_proficiency(draw: st.DrawFn, with_evidence: bool = True) -> DomainProficiency:
    """Generate a DomainProficiency."""
    domain = draw(st.sampled_from(_VALID_DOMAINS))
    proficiency_level = draw(st.sampled_from(_VALID_PROFICIENCY_LEVELS))
    confidence_score = draw(st.floats(min_value=0.0, max_value=1.0))
    if with_evidence:
        evidence_list = draw(st.lists(evidence_reference(), min_size=0, max_size=3))
    else:
        evidence_list = []
    return DomainProficiency(
        domain=domain,
        proficiency_level=proficiency_level,
        confidence_score=confidence_score,
        evidence=evidence_list,
    )


@st.composite
def analysis_result_for_evidence(draw: st.DrawFn) -> AnalysisResult:
    """Generate a minimal AnalysisResult for testing _ensure_evidence_completeness."""
    well_evidenced = draw(st.lists(skill_assessment(classification="well-evidenced"), min_size=0, max_size=3))
    unsupported = draw(st.lists(skill_assessment(classification="unsupported"), min_size=0, max_size=3))
    implicit = draw(st.lists(skill_assessment(classification="implicit"), min_size=0, max_size=3))

    weaknesses = draw(st.lists(weakness_item(), min_size=0, max_size=3))
    primary = draw(st.one_of(st.none(), domain_proficiency()))
    secondaries = draw(st.lists(domain_proficiency(), min_size=0, max_size=2))

    # Optionally include a job match report with missing requirements
    include_job_match = draw(st.booleans())
    job_match_report = None
    if include_job_match:
        missing_reqs = draw(st.lists(
            st.builds(
                MissingRequirement,
                requirement=st.text(min_size=5, max_size=100, alphabet=st.characters(
                    whitelist_categories=("L", "Zs", "Nd"), max_codepoint=127,
                )),
                requirement_type=st.sampled_from(["skill", "competency", "responsibility"]),
                evidence_sought=st.text(min_size=5, max_size=80, alphabet=st.characters(
                    whitelist_categories=("L", "Zs", "Nd"), max_codepoint=127,
                )),
            ),
            min_size=0,
            max_size=3,
        ))
        job_match_report = JobMatchReport(
            keyword_match_percentage=50,
            skills_match_percentage=50,
            responsibility_match_percentage=50,
            overall_job_match_score=50,
            weights=JobMatchWeights(),
            missing_requirements=missing_reqs,
        )

    return AnalysisResult(
        user_id="test-user",
        file_id="test-file",
        language="en",
        analysis_confidence=0.8,
        ats_compatibility=ATSCompatibilityResult(
            overall_score=70,
            structure_score=70,
            readability_score=70,
            completeness_score=70,
            keyword_coverage_score=70,
            weights=ATSWeights(),
            scoring_breakdown=[],
        ),
        layout_evaluation=LayoutEvaluation(
            quality_rating="good",
            section_ordering_assessment="ok",
            content_density_assessment="ok",
            whitespace_balance_assessment="ok",
            information_hierarchy_assessment="ok",
            missing_sections=[],
            commentary="",
        ),
        weakness_report=weaknesses,
        improvement_suggestions=[],
        cv_completeness=CVCompletenessReport(
            contact_info=True, summary=True, skills=True,
            experience=True, education=True, projects=True,
            completeness_status="complete", missing_sections=[],
        ),
        quantifiable_achievement=QuantifiableAchievementResult(
            quantifiable_coverage_ratio=50,
            total_entries=2,
            entries_with_quantifiable=1,
            flagged_entries=[],
        ),
        skills_analysis=SkillsAnalysisResult(
            well_evidenced=well_evidenced,
            unsupported=unsupported,
            implicit=implicit,
        ),
        competency_profile=CompetencyProfile(
            primary_domain=primary,
            secondary_domains=secondaries,
        ),
        evidence_support=[],
        job_match_report=job_match_report,
    )


# --- Property 18 Tests ---


class TestPropertyFlaggedEntriesBeforeAfterExamples:
    """Property 18: Flagged entries include before/after examples.

    For any experience entry flagged as lacking quantifiable achievements,
    the associated FlaggedEntry SHALL contain non-empty before_example
    and after_example fields.

    **Validates: Requirements 7.3**
    """

    @given(
        entries=st.lists(
            experience_entry_without_quantifiable(),
            min_size=1,
            max_size=10,
        ),
    )
    @settings(max_examples=100)
    def test_flagged_entries_have_non_empty_before_and_after(
        self,
        entries: list[str],
    ):
        """All flagged entries have non-empty before_example and after_example."""
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        # All entries without quantifiable data should be flagged
        for flagged in result.flagged_entries:
            assert flagged.entry_text != "", (
                "FlaggedEntry.entry_text must not be empty"
            )
            assert flagged.before_example != "", (
                f"FlaggedEntry.before_example must not be empty for entry: "
                f"'{flagged.entry_text[:50]}...'"
            )
            assert flagged.after_example != "", (
                f"FlaggedEntry.after_example must not be empty for entry: "
                f"'{flagged.entry_text[:50]}...'"
            )

    @given(
        entries=st.lists(
            st.text(min_size=5, max_size=100, alphabet=st.characters(
                whitelist_categories=("L", "Zs"), max_codepoint=127,
            )),
            min_size=1,
            max_size=8,
        ),
    )
    @settings(max_examples=100)
    def test_flagged_entries_all_fields_non_empty_random_text(
        self,
        entries: list[str],
    ):
        """Random text entries (unlikely to have quantifiable data) produce valid flags."""
        # Filter out entries that might accidentally contain numbers
        filtered = [e for e in entries if not any(c.isdigit() for c in e)]
        assume(len(filtered) >= 1)

        result = RuleBasedAnalyzers.compute_quantifiable_coverage(filtered)

        for flagged in result.flagged_entries:
            assert flagged.entry_text != "", "entry_text must not be empty"
            assert flagged.before_example != "", "before_example must not be empty"
            assert flagged.after_example != "", "after_example must not be empty"


# --- Property 24 Tests ---


class TestPropertyEvidenceSupportCompleteness:
    """Property 24: Evidence support completeness.

    For any major conclusion in the Analysis_Result (skill assessment,
    weakness, ATS sub-score, proficiency level, missing requirement),
    at least one EvidenceReference SHALL exist. Each EvidenceReference
    SHALL have evidence_type from the valid set and source_text of no
    more than 300 characters.

    **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5**
    """

    @given(result=analysis_result_for_evidence())
    @settings(max_examples=100)
    def test_every_conclusion_has_evidence_after_ensure(
        self,
        result: AnalysisResult,
    ):
        """After _ensure_evidence_completeness, every major conclusion has evidence."""
        service = _make_service()
        processed = service._ensure_evidence_completeness(result)

        # Check skill assessments have evidence
        for assessment in processed.skills_analysis.well_evidenced:
            assert len(assessment.evidence) >= 1, (
                f"Well-evidenced skill '{assessment.skill_name}' has no evidence"
            )

        for assessment in processed.skills_analysis.unsupported:
            assert len(assessment.evidence) >= 1, (
                f"Unsupported skill '{assessment.skill_name}' has no evidence"
            )

        for assessment in processed.skills_analysis.implicit:
            assert len(assessment.evidence) >= 1, (
                f"Implicit skill '{assessment.skill_name}' has no evidence"
            )

        # Check weaknesses have evidence
        for w in processed.weakness_report:
            assert w.evidence is not None, (
                f"Weakness '{w.weakness_type}' has no evidence"
            )

        # Check competency profile domains have evidence
        if processed.competency_profile.primary_domain is not None:
            assert len(processed.competency_profile.primary_domain.evidence) >= 1, (
                "Primary domain has no evidence"
            )

        for domain in processed.competency_profile.secondary_domains:
            assert len(domain.evidence) >= 1, (
                f"Secondary domain '{domain.domain}' has no evidence"
            )

        # Check evidence_support list is populated
        assert len(processed.evidence_support) >= 1 or (
            len(processed.skills_analysis.well_evidenced) == 0
            and len(processed.skills_analysis.unsupported) == 0
            and len(processed.skills_analysis.implicit) == 0
            and len(processed.weakness_report) == 0
            and processed.competency_profile.primary_domain is None
            and len(processed.competency_profile.secondary_domains) == 0
            and (processed.job_match_report is None or len(processed.job_match_report.missing_requirements) == 0)
        ), "evidence_support should not be empty when conclusions exist"

    @given(result=analysis_result_for_evidence())
    @settings(max_examples=100)
    def test_evidence_references_have_valid_type_and_bounded_source_text(
        self,
        result: AnalysisResult,
    ):
        """All EvidenceReferences have valid evidence_type and source_text <= 300 chars."""
        service = _make_service()
        processed = service._ensure_evidence_completeness(result)

        for ref in processed.evidence_support:
            assert ref.evidence_type in _VALID_EVIDENCE_TYPES, (
                f"Invalid evidence_type: '{ref.evidence_type}'"
            )
            assert len(ref.source_text) <= 300, (
                f"source_text too long ({len(ref.source_text)} chars): "
                f"'{ref.source_text[:50]}...'"
            )


# --- Property 25 Tests ---


class TestPropertyInsufficientEvidenceMarking:
    """Property 25: Insufficient evidence marking.

    For any conclusion where no supporting evidence can be found,
    the evidence_status SHALL be "insufficient_evidence" and the
    associated confidence_score SHALL be below 0.5.

    **Validates: Requirements 11.6**
    """

    @given(
        domain=st.sampled_from(_VALID_DOMAINS),
        proficiency=st.sampled_from(_VALID_PROFICIENCY_LEVELS),
        confidence=st.floats(min_value=0.5, max_value=1.0),
    )
    @settings(max_examples=100)
    def test_domain_without_evidence_gets_insufficient_status_and_low_confidence(
        self,
        domain: str,
        proficiency: str,
        confidence: float,
    ):
        """Domains with no evidence get insufficient_evidence status and confidence < 0.5."""
        # Create a domain with NO evidence and a high confidence score
        primary = DomainProficiency(
            domain=domain,
            proficiency_level=proficiency,
            confidence_score=confidence,
            evidence=[],
        )
        result = AnalysisResult(
            user_id="test-user",
            file_id="test-file",
            language="en",
            analysis_confidence=0.8,
            ats_compatibility=ATSCompatibilityResult(
                overall_score=70,
                structure_score=70,
                readability_score=70,
                completeness_score=70,
                keyword_coverage_score=70,
                weights=ATSWeights(),
                scoring_breakdown=[],
            ),
            layout_evaluation=LayoutEvaluation(
                quality_rating="good",
                section_ordering_assessment="ok",
                content_density_assessment="ok",
                whitespace_balance_assessment="ok",
                information_hierarchy_assessment="ok",
                missing_sections=[],
                commentary="",
            ),
            weakness_report=[],
            improvement_suggestions=[],
            cv_completeness=CVCompletenessReport(
                contact_info=True, summary=True, skills=True,
                experience=True, education=True, projects=True,
                completeness_status="complete", missing_sections=[],
            ),
            quantifiable_achievement=QuantifiableAchievementResult(
                quantifiable_coverage_ratio=50,
                total_entries=2,
                entries_with_quantifiable=1,
                flagged_entries=[],
            ),
            skills_analysis=SkillsAnalysisResult(
                well_evidenced=[],
                unsupported=[],
                implicit=[],
            ),
            competency_profile=CompetencyProfile(
                primary_domain=primary,
                secondary_domains=[],
            ),
            evidence_support=[],
            job_match_report=None,
        )

        service = _make_service()
        processed = service._ensure_evidence_completeness(result)

        # Primary domain had no evidence, so it should be marked insufficient
        assert processed.competency_profile.primary_domain is not None
        primary_result = processed.competency_profile.primary_domain

        # Confidence should be capped below 0.5
        assert primary_result.confidence_score < 0.5, (
            f"Expected confidence < 0.5 for domain without evidence, "
            f"got {primary_result.confidence_score}"
        )

        # Evidence should be added with insufficient_evidence status
        assert len(primary_result.evidence) >= 1, (
            "Domain without original evidence should have evidence added"
        )
        has_insufficient = any(
            ref.evidence_status == "insufficient_evidence"
            for ref in primary_result.evidence
        )
        assert has_insufficient, (
            "Added evidence should have status 'insufficient_evidence'"
        )

    @given(
        skill_name=st.text(min_size=2, max_size=30, alphabet=st.characters(
            whitelist_categories=("L", "Nd"), max_codepoint=127,
        )),
    )
    @settings(max_examples=100)
    def test_unsupported_skill_without_evidence_gets_insufficient_status(
        self,
        skill_name: str,
    ):
        """Unsupported skills with no evidence get insufficient_evidence status."""
        # Create an unsupported skill with no evidence
        unsupported_skill = SkillAssessment(
            skill_name=skill_name,
            classification="unsupported",
            evidence=[],
        )
        result = AnalysisResult(
            user_id="test-user",
            file_id="test-file",
            language="en",
            analysis_confidence=0.8,
            ats_compatibility=ATSCompatibilityResult(
                overall_score=70,
                structure_score=70,
                readability_score=70,
                completeness_score=70,
                keyword_coverage_score=70,
                weights=ATSWeights(),
                scoring_breakdown=[],
            ),
            layout_evaluation=LayoutEvaluation(
                quality_rating="good",
                section_ordering_assessment="ok",
                content_density_assessment="ok",
                whitespace_balance_assessment="ok",
                information_hierarchy_assessment="ok",
                missing_sections=[],
                commentary="",
            ),
            weakness_report=[],
            improvement_suggestions=[],
            cv_completeness=CVCompletenessReport(
                contact_info=True, summary=True, skills=True,
                experience=True, education=True, projects=True,
                completeness_status="complete", missing_sections=[],
            ),
            quantifiable_achievement=QuantifiableAchievementResult(
                quantifiable_coverage_ratio=50,
                total_entries=2,
                entries_with_quantifiable=1,
                flagged_entries=[],
            ),
            skills_analysis=SkillsAnalysisResult(
                well_evidenced=[],
                unsupported=[unsupported_skill],
                implicit=[],
            ),
            competency_profile=CompetencyProfile(
                primary_domain=None,
                secondary_domains=[],
            ),
            evidence_support=[],
            job_match_report=None,
        )

        service = _make_service()
        processed = service._ensure_evidence_completeness(result)

        # The unsupported skill should have evidence with insufficient_evidence status
        assert len(processed.skills_analysis.unsupported) == 1
        skill_result = processed.skills_analysis.unsupported[0]
        assert len(skill_result.evidence) >= 1, (
            f"Unsupported skill '{skill_name}' should have evidence added"
        )
        has_insufficient = any(
            ref.evidence_status == "insufficient_evidence"
            for ref in skill_result.evidence
        )
        assert has_insufficient, (
            f"Unsupported skill '{skill_name}' evidence should have "
            f"status 'insufficient_evidence'"
        )
