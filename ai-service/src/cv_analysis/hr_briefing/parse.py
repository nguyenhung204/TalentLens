"""HR briefing: parse + normalize the LLM ``hr_briefing`` block."""

from __future__ import annotations

from ..models import (
    HrBriefing,
    HrInterviewProbe,
    HrJdGap,
    HrJdWeakness,
    HrLayoutAssessment,
    HrRiskFlag,
    HrSeniorityFit,
    HrStrengthItem,
)
from .experience import _as_float, _build_experience_fit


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


def _norm_severity(value: object) -> str:
    s = str(value or "minor").lower()
    return s if s in ("critical", "major", "minor") else "minor"


def _norm_difficulty(value: object) -> str:
    s = str(value or "medium").lower()
    return s if s in ("easy", "medium", "hard") else "medium"
