"""HR briefing: screening risk flags derived from skills analysis."""

from __future__ import annotations

from ..models import (
    HrRiskFlag,
    SkillsAnalysisResult,
)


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
