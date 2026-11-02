"""HR briefing: enrich with rule signals and build the final briefing."""

from __future__ import annotations

from .dedupe import (
    _dedupe_gaps,
    _dedupe_jd_weaknesses,
    _dedupe_probes,
    _dedupe_risks,
    _dedupe_strengths,
)
from .experience import _build_experience_fit, _experience_jd_weakness
from .gaps import _jd_gaps, _jd_weaknesses_from_match
from .parse import parse_hr_briefing_from_llm
from .probes import _probes_from_interview_qs, _probes_from_unsupported
from .recommend import _recommend, _seniority_fit
from .risks import _unsupported_skill_risks
from .strengths import _strengths_from_skills
from ..models import (
    CompetencyProfile,
    EvidenceReference,
    HrBriefing,
    HrInterviewProbe,
    HrLayoutAssessment,
    HrRiskFlag,
    InterviewQuestion,
    JobMatchReport,
    MissingSkillsAnalysis,
    SkillsAnalysisResult,
)


def enrich_hr_briefing(
    base: HrBriefing | None,
    *,
    skills_analysis: SkillsAnalysisResult,
    competency_profile: CompetencyProfile,
    evidence_support: list[EvidenceReference],
    interview_questions: list[InterviewQuestion] | None = None,
    job_match_report: JobMatchReport | None = None,
    missing_skills_analysis: MissingSkillsAnalysis | None = None,
    stage_risks: list[HrRiskFlag] | None = None,
    stage_probes: list[HrInterviewProbe] | None = None,
    stage_layout: HrLayoutAssessment | None = None,
    cv_years: float | None = None,
    jd_required_years: float | None = None,
    missing_sections: list[str] | None = None,
) -> HrBriefing:
    """Merge LLM briefing with deterministic signals (skills, JD, stage risks)."""
    briefing = base or HrBriefing(
        hire_recommendation="interview",
        recommendation_rationale="Insufficient LLM briefing — using rule-based screening signals.",
    )

    strengths = list(briefing.top_strengths)
    strengths.extend(_strengths_from_skills(skills_analysis, competency_profile, evidence_support))
    briefing.top_strengths = _dedupe_strengths(strengths)[:6]

    risks = list(briefing.risk_flags)
    risks.extend(stage_risks or [])
    risks.extend(_unsupported_skill_risks(skills_analysis))
    briefing.risk_flags = _dedupe_risks(risks)[:8]

    probes = list(briefing.interview_probes)
    probes.extend(stage_probes or [])
    probes.extend(_probes_from_interview_qs(interview_questions or []))
    probes.extend(_probes_from_unsupported(skills_analysis))
    briefing.interview_probes = _dedupe_probes(probes)[:8]

    gaps = list(briefing.jd_gaps)
    gaps.extend(_jd_gaps(job_match_report, missing_skills_analysis))
    briefing.jd_gaps = _dedupe_gaps(gaps)[:8]

    if briefing.fit_score is None and job_match_report:
        briefing.fit_score = job_match_report.overall_job_match_score

    if briefing.seniority_fit is None:
        briefing.seniority_fit = _seniority_fit(competency_profile)

    # Deterministic years-of-experience comparison takes priority over any
    # LLM guess, since it's computed from actual CV dates + JD text.
    experience_fit = _build_experience_fit(cv_years=cv_years, jd_required_years=jd_required_years)
    if experience_fit is not None:
        briefing.experience_fit = experience_fit

    if stage_layout is not None:
        briefing.layout = stage_layout
    elif briefing.layout is None:
        briefing.layout = HrLayoutAssessment(
            quality_rating="fair",
            missing_sections=list(missing_sections or []),
            commentary="Layout assessed from CV section presence; no detailed LLM review available.",
        )
    elif missing_sections and not briefing.layout.missing_sections:
        briefing.layout.missing_sections = list(missing_sections)

    jd_weaknesses = list(briefing.jd_weaknesses)
    jd_weaknesses.extend(_jd_weaknesses_from_match(job_match_report, missing_skills_analysis))
    exp_weakness = _experience_jd_weakness(briefing.experience_fit)
    if exp_weakness is not None:
        jd_weaknesses.append(exp_weakness)
    briefing.jd_weaknesses = _dedupe_jd_weaknesses(jd_weaknesses)[:8]

    # Always recompute when no LLM base, or when LLM omitted a rationale.
    if base is None or not (briefing.recommendation_rationale or "").strip():
        rec, rationale = _recommend(
            fit_score=briefing.fit_score,
            risk_flags=briefing.risk_flags,
            jd_gaps=briefing.jd_gaps,
            strengths=briefing.top_strengths,
        )
        briefing.hire_recommendation = rec
        briefing.recommendation_rationale = rationale

    return briefing


def build_hr_briefing(
    *,
    skills_analysis: SkillsAnalysisResult,
    competency_profile: CompetencyProfile,
    evidence_support: list[EvidenceReference],
    interview_questions: list[InterviewQuestion] | None = None,
    job_match_report: JobMatchReport | None = None,
    missing_skills_analysis: MissingSkillsAnalysis | None = None,
    llm_result: dict | None = None,
    stage_risks: list[HrRiskFlag] | None = None,
    stage_probes: list[HrInterviewProbe] | None = None,
    stage_layout: HrLayoutAssessment | None = None,
    cv_years: float | None = None,
    jd_required_years: float | None = None,
    missing_sections: list[str] | None = None,
) -> HrBriefing:
    """Build the recruiter HR briefing from optional LLM output + rule signals.

    This is the sole path to an ``AnalysisResult.hr_briefing`` — there is no
    separate ATS score, layout report, or candidate-coaching suggestion list.
    Screening risks (CV-internal quality issues) and JD-relative weaknesses
    (CV vs JD fit gaps, including years-of-experience) are both surfaced here.
    """
    parsed = parse_hr_briefing_from_llm(llm_result or {})
    return enrich_hr_briefing(
        parsed,
        skills_analysis=skills_analysis,
        competency_profile=competency_profile,
        evidence_support=evidence_support,
        interview_questions=interview_questions,
        job_match_report=job_match_report,
        missing_skills_analysis=missing_skills_analysis,
        stage_risks=stage_risks,
        stage_probes=stage_probes,
        stage_layout=stage_layout,
        cv_years=cv_years,
        jd_required_years=jd_required_years,
        missing_sections=missing_sections,
    )
