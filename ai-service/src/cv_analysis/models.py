"""Data models for CV analysis results."""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class EvidenceReference:
    """Traceable reference linking a conclusion to CV content."""

    evidence_type: str  # "matched_cv_section", "project_description", "experience_entry",
    # "matched_keyword", "education_entry", "skill_listing"
    source_text: str  # Max 300 characters
    conclusion_reference: str  # What conclusion this evidence supports
    evidence_status: str  # "sufficient" or "insufficient_evidence"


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
class HrStrengthItem:
    """A recruiter-facing strength claim with evidence."""

    claim: str
    evidence: str


@dataclass
class HrRiskFlag:
    """Hiring risk / screening flag for recruiters."""

    code: str
    severity: str  # "critical" | "major" | "minor"
    description: str
    evidence: str


@dataclass
class HrInterviewProbe:
    """Interview probe HR should ask in a live screen."""

    question: str
    target_skill: str
    why: str
    difficulty: str  # "easy" | "medium" | "hard"


@dataclass
class HrJdGap:
    """JD requirement not evidenced on the CV."""

    requirement: str
    importance: str  # "critical" | "recommended" | "optional"
    evidence_sought: str


@dataclass
class HrSeniorityFit:
    """Seniority / level alignment vs role expectation."""

    expected: str
    detected: str
    gap: str
    evidence: list[str] = field(default_factory=list)


@dataclass
class HrExperienceFit:
    """Years-of-experience comparison: CV vs JD-required years."""

    cv_years: float | None = None
    jd_required_years: float | None = None
    gap_years: float | None = None  # jd_required_years - cv_years, when both known
    assessment: str = "unknown"  # "meets" | "below" | "exceeds" | "unknown"


@dataclass
class HrJdWeakness:
    """A CV-vs-JD relative weakness — fit gap, not candidate coaching."""

    category: str  # "skill_gap" | "experience_years" | "responsibility_gap" | "seniority_gap"
    description: str
    severity: str  # "critical" | "major" | "minor"
    cv_evidence: str = ""
    jd_requirement: str = ""


@dataclass
class HrLayoutAssessment:
    """CV layout/structure quality — nested under HrBriefing."""

    quality_rating: str  # "poor", "fair", "good", "excellent"
    missing_sections: list[str] = field(default_factory=list)
    commentary: str = ""


@dataclass
class HrBriefing:
    """Recruiter decision brief — not candidate coaching."""

    hire_recommendation: str  # "advance" | "interview" | "hold" | "reject"
    recommendation_rationale: str
    fit_score: int | None = None
    seniority_fit: HrSeniorityFit | None = None
    experience_fit: HrExperienceFit | None = None
    layout: HrLayoutAssessment | None = None
    top_strengths: list[HrStrengthItem] = field(default_factory=list)
    risk_flags: list[HrRiskFlag] = field(default_factory=list)
    interview_probes: list[HrInterviewProbe] = field(default_factory=list)
    jd_gaps: list[HrJdGap] = field(default_factory=list)
    jd_weaknesses: list[HrJdWeakness] = field(default_factory=list)


@dataclass
class AnalysisResult:
    """Complete CV analysis output."""

    user_id: str
    file_id: str
    language: str  # "en" or "vi"
    analysis_confidence: float  # 0.0 to 1.0
    cv_completeness: CVCompletenessReport
    quantifiable_achievement: QuantifiableAchievementResult
    skills_analysis: SkillsAnalysisResult
    competency_profile: CompetencyProfile
    evidence_support: list[EvidenceReference]
    interview_questions: list[InterviewQuestion] = field(default_factory=list)
    job_match_report: JobMatchReport | None = None  # None when no JD provided
    missing_skills_analysis: MissingSkillsAnalysis | None = None  # None when no JD provided
    hr_briefing: HrBriefing | None = None
    analysis_duration_ms: int = 0
    created_at: str = ""  # ISO 8601 timestamp
