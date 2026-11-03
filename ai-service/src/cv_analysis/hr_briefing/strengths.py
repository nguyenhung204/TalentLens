"""HR briefing: strengths derived from skills / competency evidence."""

from __future__ import annotations

from ..models import (
    CompetencyProfile,
    EvidenceReference,
    HrStrengthItem,
    SkillsAnalysisResult,
)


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
