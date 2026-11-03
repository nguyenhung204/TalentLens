"""HR briefing: interview probes from questions and unsupported skills."""

from __future__ import annotations

from ..models import (
    HrInterviewProbe,
    InterviewQuestion,
    SkillsAnalysisResult,
)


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
