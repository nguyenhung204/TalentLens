"""HR briefing: seniority fit and hire recommendation."""

from __future__ import annotations

from ..models import (
    CompetencyProfile,
    HrJdGap,
    HrRiskFlag,
    HrSeniorityFit,
    HrStrengthItem,
)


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
