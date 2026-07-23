"""Critic layer: check consistency on the recruiter-facing HR briefing."""

from __future__ import annotations

from ..models import AnalysisResult


class ResultValidator:
    """Post-process HR briefing to remove contradictory screening signals."""

    def validate(self, result: AnalysisResult) -> AnalysisResult:
        briefing = result.hr_briefing
        if briefing is None:
            return result

        well_evidenced_names = {
            a.skill_name.lower() for a in result.skills_analysis.well_evidenced
        }
        if well_evidenced_names:
            briefing.risk_flags = [
                r
                for r in briefing.risk_flags
                if not (
                    r.code == "unsupported_skill"
                    and any(
                        name in r.description.lower() or name in r.evidence.lower()
                        for name in well_evidenced_names
                    )
                )
            ]

        # Drop coaching-style metric rewrite probes when coverage is already strong.
        if result.quantifiable_achievement.quantifiable_coverage_ratio >= 80:
            briefing.interview_probes = [
                p
                for p in briefing.interview_probes
                if not (
                    "metric" in p.question.lower()
                    or "quantif" in p.question.lower()
                    or "rewrite" in p.question.lower()
                )
            ]

        result.hr_briefing = briefing
        return result
