"""HR briefing: JD gaps and CV-vs-JD weaknesses."""

from __future__ import annotations

from ..models import (
    HrJdGap,
    HrJdWeakness,
    JobMatchReport,
    MissingSkillsAnalysis,
)


_IMPORTANCE_MAP = {3: "critical", 2: "recommended", 1: "optional"}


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
