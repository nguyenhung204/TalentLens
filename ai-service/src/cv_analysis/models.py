"""Data models for CV analysis results."""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class ATSWeights:
    """Configurable weights for ATS compatibility scoring components."""

    structure: float = 0.30
    readability: float = 0.25
    completeness: float = 0.25
    keyword_coverage: float = 0.20


@dataclass
class ScoringComponent:
    """Individual factor contribution to the ATS composite score."""

    factor: str
    score: int
    weight: float
    weighted_contribution: float


@dataclass
class ATSCompatibilityResult:
    """ATS compatibility scoring breakdown."""

    overall_score: int  # 0–100
    structure_score: int  # 0–100
    readability_score: int  # 0–100
    completeness_score: int  # 0–100
    keyword_coverage_score: int  # 0–100
    weights: ATSWeights
    scoring_breakdown: list[ScoringComponent]


@dataclass
class EvidenceReference:
    """Traceable reference linking a conclusion to CV content."""

    evidence_type: str  # "matched_cv_section", "project_description", "experience_entry",
    # "matched_keyword", "education_entry", "skill_listing"
    source_text: str  # Max 300 characters
    conclusion_reference: str  # What conclusion this evidence supports
    evidence_status: str  # "sufficient" or "insufficient_evidence"


@dataclass
class LayoutEvaluation:
    """CV layout and structure quality assessment."""

    quality_rating: str  # "poor", "fair", "good", "excellent"
    section_ordering_assessment: str
    content_density_assessment: str
    whitespace_balance_assessment: str
    information_hierarchy_assessment: str
    missing_sections: list[str]
    commentary: str


@dataclass
class WeaknessItem:
    """Single weakness identified in the CV."""

    weakness_type: str  # "vague_description", "employment_gap", "missing_contact",
    # "inconsistent_dates", "unsupported_skill"
    severity: str  # "critical", "major", "minor"
    description: str
    affected_section: str
    evidence: EvidenceReference


@dataclass
class ImprovementSuggestion:
    """Actionable improvement recommendation."""

    section_reference: str  # e.g., "Summary", "Skills", "Experience"
    issue: str  # One sentence identifying the issue
    recommendation: str  # Max 200 characters
    priority: int  # 1 = highest priority
    related_weakness_type: str | None = None


@dataclass
class JobMatchWeights:
    """Configurable weights for job match scoring components."""

    skills: float = 0.40
    responsibility: float = 0.35
    keyword: float = 0.25


@dataclass
class MissingRequirement:
    """A JD requirement not evidenced in the CV."""

    requirement: str
    requirement_type: str  # "skill", "competency", "responsibility"
    evidence_sought: str


@dataclass
class JobMatchReport:
    """Job description match analysis."""

    keyword_match_percentage: int  # 0–100
    skills_match_percentage: int  # 0–100
    responsibility_match_percentage: int  # 0–100
    overall_job_match_score: int  # 0–100 (weighted composite)
    weights: JobMatchWeights
    missing_requirements: list[MissingRequirement]


@dataclass
class MissingSkillItem:
    """A skill required by JD but not evidenced in the CV."""

    skill_name: str
    importance_score: int  # 1 (optional), 2 (recommended), 3 (critical)
    importance_confidence: float  # 0.0 to 1.0
    source_in_jd: str  # "required_skills", "competencies", "contextual"


@dataclass
class MissingSkillsAnalysis:
    """Analysis of skills required by JD but not evidenced in CV."""

    missing_skills: list[MissingSkillItem]


@dataclass
class EmploymentGap:
    """A detected gap between consecutive employment periods."""

    gap_start: str  # e.g., "June 2020"
    gap_end: str  # e.g., "January 2021"
    gap_months: int


@dataclass
class FlaggedEntry:
    """Experience entry lacking quantifiable achievements with improvement example."""

    entry_text: str
    before_example: str
    after_example: str


@dataclass
class QuantifiableAchievementResult:
    """Assessment of quantifiable data in experience entries."""

    quantifiable_coverage_ratio: int  # 0–100
    total_entries: int
    entries_with_quantifiable: int
    flagged_entries: list[FlaggedEntry]


@dataclass
class CVCompletenessReport:
    """Boolean presence report for standard CV sections."""

    contact_info: bool
    summary: bool
    skills: bool
    experience: bool
    education: bool
    projects: bool
    completeness_status: str  # "complete" or "incomplete"
    missing_sections: list[str]


@dataclass
class SkillAssessment:
    """Classification of a single skill with supporting evidence."""

    skill_name: str
    classification: str  # "well-evidenced", "unsupported", "implicit"
    evidence: list[EvidenceReference]


@dataclass
class SkillsAnalysisResult:
    """Cross-referenced skills evidence analysis."""

    well_evidenced: list[SkillAssessment]
    unsupported: list[SkillAssessment]
    implicit: list[SkillAssessment]
    experience_duration: dict[str, float] | None = None  # domain -> years, None if dates unavailable


@dataclass
class DomainProficiency:
    """Proficiency assessment for a single skill domain."""

    domain: str  # "Backend", "Frontend", "DevOps", "Cloud", "Data Engineering",
    # "Machine Learning", "Mobile", "Security", "QA", "Management"
    proficiency_level: str  # "beginner", "intermediate", "advanced", "expert"
    confidence_score: float  # 0.0 to 1.0
    evidence: list[EvidenceReference]


@dataclass
class CompetencyProfile:
    """Candidate competency assessment by skill domain."""

    primary_domain: DomainProficiency | None = None
    secondary_domains: list[DomainProficiency] = field(default_factory=list)
    insufficient_evidence: bool = False  # True when CV lacks data for profiling


@dataclass
class ConfidenceFactors:
    """Factors contributing to overall analysis confidence."""

    parseable_sections_count: int
    total_word_count: int
    has_date_ranges: bool
    description_specificity: float  # 0.0 to 1.0


@dataclass
class AnalysisConfidenceResult:
    """Confidence scoring for overall analysis reliability."""

    overall_confidence: float  # 0.0 to 1.0
    factors: ConfidenceFactors


@dataclass
class InterviewQuestion:
    """A personalized technical interview question generated from CV analysis."""

    question: str
    target_skill: str
    difficulty: str  # "medium" or "hard"
    follow_up: str


@dataclass
class AnalysisResult:
    """Complete CV analysis output."""

    user_id: str
    file_id: str
    language: str  # "en" or "vi"
    analysis_confidence: float  # 0.0 to 1.0
    ats_compatibility: ATSCompatibilityResult
    layout_evaluation: LayoutEvaluation
    weakness_report: list[WeaknessItem]
    improvement_suggestions: list[ImprovementSuggestion]
    cv_completeness: CVCompletenessReport
    quantifiable_achievement: QuantifiableAchievementResult
    skills_analysis: SkillsAnalysisResult
    competency_profile: CompetencyProfile
    evidence_support: list[EvidenceReference]
    interview_questions: list[InterviewQuestion] = field(default_factory=list)
    job_match_report: JobMatchReport | None = None  # None when no JD provided
    missing_skills_analysis: MissingSkillsAnalysis | None = None  # None when no JD provided
    analysis_duration_ms: int = 0
    created_at: str = ""  # ISO 8601 timestamp
