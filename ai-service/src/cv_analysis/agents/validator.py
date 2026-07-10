"""Critic layer: check consistency and remove contradictions."""

from __future__ import annotations

from ..models import AnalysisResult


class ResultValidator:
    """Critic layer: check consistency and remove contradictions."""

    def validate(self, result: AnalysisResult) -> AnalysisResult:
        """Post-processing validation to remove contradictory signals.

        Fixes:
        1. If quantifiable_coverage_ratio > 50 but suggestions say "add metrics" → remove
        2. If a skill is well-evidenced but also in weakness as unsupported_skill → remove weakness
        3. If completeness_status == "complete" but suggestions say "add missing sections" → remove
        4. If quantifiable_coverage_ratio >= 80 and suggestion mentions "metrics"/"quantify" → remove
        """
        # 1. Remove "add metrics" suggestions when quantifiable coverage is good
        if result.quantifiable_achievement.quantifiable_coverage_ratio > 50:
            result.improvement_suggestions = [
                s for s in result.improvement_suggestions
                if not (
                    "metric" in s.issue.lower()
                    or "metric" in s.recommendation.lower()
                    or "quantif" in s.issue.lower()
                )
            ]

        # 2. Remove unsupported_skill weaknesses for skills that are well-evidenced
        well_evidenced_names = {
            a.skill_name.lower() for a in result.skills_analysis.well_evidenced
        }
        if well_evidenced_names:
            result.weakness_report = [
                w for w in result.weakness_report
                if not (
                    w.weakness_type == "unsupported_skill"
                    and any(
                        skill_name in w.description.lower() or skill_name in w.evidence.source_text.lower()
                        for skill_name in well_evidenced_names
                    )
                )
            ]

        # 3. Remove "add missing sections" suggestions when CV is complete
        if result.cv_completeness.completeness_status == "complete":
            result.improvement_suggestions = [
                s for s in result.improvement_suggestions
                if not (
                    "missing section" in s.issue.lower()
                    or "missing section" in s.recommendation.lower()
                    or "add missing section" in s.recommendation.lower()
                )
            ]

        # 4. Stricter metric suggestion removal at high quantifiable coverage
        if result.quantifiable_achievement.quantifiable_coverage_ratio >= 80:
            result.improvement_suggestions = [
                s for s in result.improvement_suggestions
                if not (
                    "metric" in s.recommendation.lower()
                    or "quantif" in s.recommendation.lower()
                    or "metric" in s.issue.lower()
                    or "quantif" in s.issue.lower()
                )
            ]

        return result
