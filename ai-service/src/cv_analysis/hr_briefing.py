"""HR briefing: parse LLM output, enrich with rule signals (CV vs JD fit)."""

from __future__ import annotations

from .models import (
    CompetencyProfile,
    EvidenceReference,
    HrBriefing,
    HrExperienceFit,
    HrInterviewProbe,
    HrJdGap,
    HrJdWeakness,
    HrLayoutAssessment,
    HrRiskFlag,
    HrSeniorityFit,
    HrStrengthItem,
    InterviewQuestion,
    JobMatchReport,
    MissingSkillsAnalysis,
    SkillsAnalysisResult,
)

_IMPORTANCE_MAP = {3: "critical", 2: "recommended", 1: "optional"}
_VALID_RECS = frozenset({"advance", "interview", "hold", "reject"})
_VALID_JD_WEAKNESS_CATEGORIES = frozenset(
    {"skill_gap", "experience_years", "responsibility_gap", "seniority_gap"}
)


def parse_hr_briefing_from_llm(llm_result: dict) -> HrBriefing | None:
    """Parse an LLM `hr_briefing` object. Returns None if absent/empty."""
    raw = llm_result.get("hr_briefing")
    if not isinstance(raw, dict) or not raw:
        return None

    rec = str(raw.get("hire_recommendation") or "interview").lower().strip()
    if rec not in _VALID_RECS:
        rec = "interview"

    strengths = [
        HrStrengthItem(
            claim=str(s.get("claim") or "")[:300],
            evidence=str(s.get("evidence") or "")[:300],
        )
        for s in (raw.get("top_strengths") or [])
        if isinstance(s, dict) and (s.get("claim") or s.get("evidence"))
    ]
    risks = [
        HrRiskFlag(
            code=str(r.get("code") or "screening_risk"),
            severity=_norm_severity(r.get("severity")),
            description=str(r.get("description") or "")[:500],
            evidence=str(r.get("evidence") or "")[:300],
        )
        for r in (raw.get("risk_flags") or [])
        if isinstance(r, dict) and r.get("description")
    ]
    probes = [
        HrInterviewProbe(
            question=str(p.get("question") or "")[:400],
            target_skill=str(p.get("target_skill") or "general"),
            why=str(p.get("why") or "")[:300],
            difficulty=_norm_difficulty(p.get("difficulty")),
        )
        for p in (raw.get("interview_probes") or [])
        if isinstance(p, dict) and p.get("question")
    ]
    gaps = [
        HrJdGap(
            requirement=str(g.get("requirement") or "")[:300],
            importance=str(g.get("importance") or "recommended"),
            evidence_sought=str(g.get("evidence_sought") or g.get("requirement") or "")[:300],
        )
        for g in (raw.get("jd_gaps") or [])
        if isinstance(g, dict) and g.get("requirement")
    ]
    jd_weaknesses = [
        HrJdWeakness(
            category=(
                str(w.get("category") or "skill_gap")
                if str(w.get("category") or "").lower() in _VALID_JD_WEAKNESS_CATEGORIES
                else "skill_gap"
            ),
            description=str(w.get("description") or "")[:500],
            severity=_norm_severity(w.get("severity")),
            cv_evidence=str(w.get("cv_evidence") or "")[:300],
            jd_requirement=str(w.get("jd_requirement") or "")[:300],
        )
        for w in (raw.get("jd_weaknesses") or [])
        if isinstance(w, dict) and w.get("description")
    ]

    seniority = None
    sr = raw.get("seniority_fit")
    if isinstance(sr, dict) and (sr.get("detected") or sr.get("gap")):
        seniority = HrSeniorityFit(
            expected=str(sr.get("expected") or "role_dependent"),
            detected=str(sr.get("detected") or ""),
            gap=str(sr.get("gap") or "aligned"),
            evidence=[str(e)[:200] for e in (sr.get("evidence") or []) if e][:3],
        )

    experience_fit = None
    ef = raw.get("experience_fit")
    if isinstance(ef, dict) and (ef.get("cv_years") is not None or ef.get("jd_required_years") is not None):
        experience_fit = _build_experience_fit(
            cv_years=_as_float(ef.get("cv_years")),
            jd_required_years=_as_float(ef.get("jd_required_years")),
        )

    layout = None
    lo = raw.get("layout")
    if isinstance(lo, dict) and lo:
        layout = HrLayoutAssessment(
            quality_rating=str(lo.get("quality_rating") or "fair"),
            missing_sections=[str(s) for s in (lo.get("missing_sections") or [])],
            commentary=str(lo.get("commentary") or "")[:600],
        )

    fit = raw.get("fit_score")
    fit_score = int(fit) if isinstance(fit, (int, float)) else None

    return HrBriefing(
        hire_recommendation=rec,
        recommendation_rationale=str(
            raw.get("recommendation_rationale") or "Review screening signals before deciding."
        )[:600],
        fit_score=fit_score,
        seniority_fit=seniority,
        experience_fit=experience_fit,
        layout=layout,
        top_strengths=strengths[:6],
        risk_flags=risks[:8],
        interview_probes=probes[:8],
        jd_gaps=gaps[:8],
        jd_weaknesses=jd_weaknesses[:8],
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


def _as_float(value: object) -> float | None:
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _build_experience_fit(
    *, cv_years: float | None, jd_required_years: float | None
) -> HrExperienceFit | None:
    """Compare CV years vs JD-required years. Returns None when both unknown."""
    if cv_years is None and jd_required_years is None:
        return None

    gap_years: float | None = None
    assessment = "unknown"
    if cv_years is not None and jd_required_years is not None:
        gap_years = round(jd_required_years - cv_years, 1)
        if gap_years > 1:
            assessment = "below"
        elif gap_years < -1:
            assessment = "exceeds"
        else:
            assessment = "meets"

    return HrExperienceFit(
        cv_years=cv_years,
        jd_required_years=jd_required_years,
        gap_years=gap_years,
        assessment=assessment,
    )


def _experience_jd_weakness(fit: HrExperienceFit | None) -> HrJdWeakness | None:
    """Surface a below-requirement experience gap as a JD-relative weakness."""
    if fit is None or fit.assessment != "below" or fit.gap_years is None:
        return None
    return HrJdWeakness(
        category="experience_years",
        description=(
            f"CV shows ~{fit.cv_years} years of relevant experience vs "
            f"~{fit.jd_required_years} years required by the JD."
        ),
        severity="major" if fit.gap_years >= 2 else "minor",
        cv_evidence=f"~{fit.cv_years} years estimated from experience date ranges",
        jd_requirement=f"~{fit.jd_required_years}+ years required",
    )


def _norm_severity(value: object) -> str:
    s = str(value or "minor").lower()
    return s if s in ("critical", "major", "minor") else "minor"


def _norm_difficulty(value: object) -> str:
    s = str(value or "medium").lower()
    return s if s in ("easy", "medium", "hard") else "medium"


def _unsupported_skill_risks(skills: SkillsAnalysisResult) -> list[HrRiskFlag]:
    return [
        HrRiskFlag(
            code="unsupported_skill",
            severity="major",
            description=(
                f"Skill '{skill.skill_name}' is listed but lacks supporting "
                "experience evidence — verify in interview."
            ),
            evidence=(
                (skill.evidence[0].source_text if skill.evidence else skill.skill_name)[:300]
            ),
        )
        for skill in skills.unsupported[:4]
    ]


def _strengths_from_skills(
    skills: SkillsAnalysisResult,
    competency: CompetencyProfile,
    evidence: list[EvidenceReference],
) -> list[HrStrengthItem]:
    items: list[HrStrengthItem] = []
    if competency.primary_domain and not competency.insufficient_evidence:
        d = competency.primary_domain
        ev = (d.evidence[0].source_text if d.evidence else "")[:300]
        items.append(
            HrStrengthItem(
                claim=(
                    f"Primary domain {d.domain} at {d.proficiency_level} "
                    f"(confidence {d.confidence_score:.0%})"
                ),
                evidence=ev,
            )
        )
    for skill in skills.well_evidenced[:5]:
        ev = (skill.evidence[0].source_text if skill.evidence else skill.skill_name)[:300]
        items.append(
            HrStrengthItem(
                claim=f"Well-evidenced skill: {skill.skill_name}",
                evidence=ev,
            )
        )
    for ref in evidence[:3]:
        if ref.evidence_status != "sufficient":
            continue
        items.append(
            HrStrengthItem(
                claim=(ref.conclusion_reference or "Supporting experience evidence")[:200],
                evidence=(ref.source_text or "")[:300],
            )
        )
    return items


def _probes_from_interview_qs(questions: list[InterviewQuestion]) -> list[HrInterviewProbe]:
    return [
        HrInterviewProbe(
            question=q.question,
            target_skill=q.target_skill or "general",
            why=q.follow_up or "Validate claimed experience depth.",
            difficulty=q.difficulty if q.difficulty in ("easy", "medium", "hard") else "medium",
        )
        for q in questions
    ]


def _probes_from_unsupported(skills: SkillsAnalysisResult) -> list[HrInterviewProbe]:
    return [
        HrInterviewProbe(
            question=(
                f"Ask the candidate to walk through a recent project using "
                f"{skill.skill_name}, including their specific ownership."
            ),
            target_skill=skill.skill_name,
            why="Skill listed without clear experience evidence.",
            difficulty="medium",
        )
        for skill in skills.unsupported[:3]
    ]


def _jd_gaps(
    job_match: JobMatchReport | None,
    missing_skills: MissingSkillsAnalysis | None,
) -> list[HrJdGap]:
    gaps: list[HrJdGap] = []
    if job_match:
        for req in job_match.missing_requirements:
            gaps.append(
                HrJdGap(
                    requirement=req.requirement,
                    importance="critical" if req.requirement_type == "skill" else "recommended",
                    evidence_sought=req.evidence_sought or req.requirement,
                )
            )
    if missing_skills:
        for skill in missing_skills.missing_skills:
            gaps.append(
                HrJdGap(
                    requirement=skill.skill_name,
                    importance=_IMPORTANCE_MAP.get(skill.importance_score, "optional"),
                    evidence_sought=skill.source_in_jd or skill.skill_name,
                )
            )
    return gaps


def _jd_weaknesses_from_match(
    job_match: JobMatchReport | None,
    missing_skills: MissingSkillsAnalysis | None,
) -> list[HrJdWeakness]:
    """Convert missing JD requirements into CV-vs-JD relative weaknesses."""
    weaknesses: list[HrJdWeakness] = []
    if job_match:
        for req in job_match.missing_requirements[:5]:
            weaknesses.append(
                HrJdWeakness(
                    category="skill_gap" if req.requirement_type == "skill" else "responsibility_gap",
                    description=f"JD requirement not evidenced on CV: {req.requirement}.",
                    severity="major" if req.requirement_type == "skill" else "minor",
                    cv_evidence="",
                    jd_requirement=req.requirement,
                )
            )
    if missing_skills:
        for skill in missing_skills.missing_skills[:5]:
            if skill.importance_score < 2:
                continue
            weaknesses.append(
                HrJdWeakness(
                    category="skill_gap",
                    description=f"JD-required skill missing from CV: {skill.skill_name}.",
                    severity="major" if skill.importance_score >= 3 else "minor",
                    cv_evidence="",
                    jd_requirement=skill.skill_name,
                )
            )
    return weaknesses


def _seniority_fit(competency: CompetencyProfile) -> HrSeniorityFit | None:
    if competency.insufficient_evidence or not competency.primary_domain:
        return None
    d = competency.primary_domain
    level = d.proficiency_level
    gap = "aligned"
    if level == "beginner":
        gap = "below_expected"
    elif level == "intermediate":
        gap = "may_need_stretch"
    elif level in ("advanced", "expert"):
        gap = "aligned_or_above"
    evidence = [(e.source_text or "")[:200] for e in (d.evidence or [])[:3]]
    return HrSeniorityFit(
        expected="role_dependent",
        detected=f"{d.domain}:{level}",
        gap=gap,
        evidence=evidence,
    )


def _recommend(
    *,
    fit_score: int | None,
    risk_flags: list[HrRiskFlag],
    jd_gaps: list[HrJdGap],
    strengths: list[HrStrengthItem],
) -> tuple[str, str]:
    critical = sum(1 for r in risk_flags if r.severity == "critical")
    major = sum(1 for r in risk_flags if r.severity == "major")
    critical_gaps = sum(1 for g in jd_gaps if g.importance == "critical")

    if critical >= 1 or (fit_score is not None and fit_score < 40):
        return (
            "reject",
            "Critical screening risks or very low JD fit — do not advance without "
            "strong compensating evidence.",
        )
    if major >= 2 or critical_gaps >= 3 or (fit_score is not None and fit_score < 60):
        return (
            "hold",
            "Material evidence gaps or middling fit — hold pending a focused "
            "technical screen on flagged areas.",
        )
    if fit_score is not None and fit_score >= 80 and critical == 0 and major == 0:
        return (
            "advance",
            "Strong JD fit with no major screening risks — advance to interview "
            f"({len(strengths)} strength signal(s) noted).",
        )
    if fit_score is None and critical == 0 and major <= 1 and strengths:
        return (
            "interview",
            "No attached JD score; profile shows usable strengths with limited "
            "major risks — interview to validate depth.",
        )
    return (
        "interview",
        "Adequate profile for a structured interview; probe unsupported skills "
        "and JD gaps before a hire decision.",
    )


def _dedupe_strengths(items: list[HrStrengthItem]) -> list[HrStrengthItem]:
    seen: set[str] = set()
    out: list[HrStrengthItem] = []
    for item in items:
        key = item.claim.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _dedupe_risks(items: list[HrRiskFlag]) -> list[HrRiskFlag]:
    seen: set[str] = set()
    out: list[HrRiskFlag] = []
    severity_rank = {"critical": 0, "major": 1, "minor": 2}
    for item in sorted(items, key=lambda f: severity_rank.get(f.severity, 9)):
        key = f"{item.code}:{item.description[:80]}".lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _dedupe_probes(items: list[HrInterviewProbe]) -> list[HrInterviewProbe]:
    seen: set[str] = set()
    out: list[HrInterviewProbe] = []
    for item in items:
        key = item.question.lower()[:80]
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _dedupe_gaps(items: list[HrJdGap]) -> list[HrJdGap]:
    seen: set[str] = set()
    out: list[HrJdGap] = []
    for item in items:
        key = item.requirement.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _dedupe_jd_weaknesses(items: list[HrJdWeakness]) -> list[HrJdWeakness]:
    seen: set[str] = set()
    out: list[HrJdWeakness] = []
    severity_rank = {"critical": 0, "major": 1, "minor": 2}
    for item in sorted(items, key=lambda w: severity_rank.get(w.severity, 9)):
        key = f"{item.category}:{item.description[:80]}".lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out
