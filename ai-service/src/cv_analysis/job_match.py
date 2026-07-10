"""Compute job match scores and missing skills."""

from __future__ import annotations

from .config import CVAnalysisConfig
from .models import (
    JobMatchReport,
    JobMatchWeights,
    MissingRequirement,
    MissingSkillItem,
    MissingSkillsAnalysis,
)
from .types import JDAnalysisResult


class JobMatchAnalyzer:
    """Compute job match scores and missing skills."""

    def __init__(self, config: CVAnalysisConfig) -> None:
        self._config = config

    def compute(
        self,
        structured_data: dict[str, list[str]],
        jd_analysis_result: JDAnalysisResult | None,
    ) -> tuple[JobMatchReport | None, MissingSkillsAnalysis | None]:
        """Compute job match scores and missing skills when JD is available.

        Returns (None, None) when no JD is provided or JD has no analyzable content.
        """
        if jd_analysis_result is None:
            return None, None

        required_skills = jd_analysis_result.required_skills
        competencies = jd_analysis_result.competencies
        key_responsibilities = jd_analysis_result.key_responsibilities

        # Guard: skip when JD has no analyzable content
        if not required_skills and not competencies and not key_responsibilities:
            return None, None

        # Build CV text corpus for matching
        cv_text = " ".join(
            entry for entries in structured_data.values() for entry in entries
        ).lower()

        cv_skills = [s.lower() for s in structured_data.get("skills", [])]
        cv_experience = [e.lower() for e in structured_data.get("experience", [])]
        cv_projects = [p.lower() for p in structured_data.get("projects", [])]

        # --- keyword_match_percentage ---
        jd_keywords = required_skills + competencies
        keyword_match_percentage = 0
        if jd_keywords:
            found = sum(1 for kw in jd_keywords if kw.lower() in cv_text)
            keyword_match_percentage = round(found / len(jd_keywords) * 100)

        # --- skills_match_percentage ---
        skills_match_percentage = 0
        matched_skills: set[str] = set()
        if required_skills:
            for skill in required_skills:
                skill_lower = skill.lower()
                # Check skills section
                if any(skill_lower in s for s in cv_skills):
                    matched_skills.add(skill)
                    continue
                # Check experience and projects
                if any(skill_lower in e for e in cv_experience) or any(
                    skill_lower in p for p in cv_projects
                ):
                    matched_skills.add(skill)
            skills_match_percentage = round(
                len(matched_skills) / len(required_skills) * 100
            )

        # --- responsibility_match_percentage ---
        responsibility_match_percentage = 0
        matched_responsibilities: set[str] = set()
        if key_responsibilities:
            for resp in key_responsibilities:
                # Keyword-based: check if significant words appear in experience
                resp_words = [
                    w for w in resp.lower().split() if len(w) > 3
                ]
                if resp_words and any(
                    any(word in entry for word in resp_words)
                    for entry in cv_experience
                ):
                    matched_responsibilities.add(resp)
            responsibility_match_percentage = round(
                len(matched_responsibilities) / len(key_responsibilities) * 100
            )

        # --- overall_job_match_score (weighted composite) ---
        w_skills = self._config.jm_skills_weight
        w_resp = self._config.jm_responsibility_weight
        w_kw = self._config.jm_keyword_weight

        overall_job_match_score = round(
            w_skills * skills_match_percentage
            + w_resp * responsibility_match_percentage
            + w_kw * keyword_match_percentage
        )

        weights = JobMatchWeights(
            skills=w_skills,
            responsibility=w_resp,
            keyword=w_kw,
        )

        # --- missing_requirements ---
        missing_requirements: list[MissingRequirement] = []

        for skill in required_skills:
            if skill not in matched_skills:
                missing_requirements.append(
                    MissingRequirement(
                        requirement=skill,
                        requirement_type="skill",
                        evidence_sought=f"Evidence of {skill} in skills, experience, or projects",
                    )
                )

        matched_competencies: set[str] = set()
        for comp in competencies:
            if comp.lower() in cv_text:
                matched_competencies.add(comp)
            else:
                missing_requirements.append(
                    MissingRequirement(
                        requirement=comp,
                        requirement_type="competency",
                        evidence_sought=f"Demonstration of {comp} in experience or projects",
                    )
                )

        for resp in key_responsibilities:
            if resp not in matched_responsibilities:
                missing_requirements.append(
                    MissingRequirement(
                        requirement=resp,
                        requirement_type="responsibility",
                        evidence_sought=f"Experience addressing: {resp}",
                    )
                )

        job_match_report = JobMatchReport(
            keyword_match_percentage=keyword_match_percentage,
            skills_match_percentage=skills_match_percentage,
            responsibility_match_percentage=responsibility_match_percentage,
            overall_job_match_score=overall_job_match_score,
            weights=weights,
            missing_requirements=missing_requirements,
        )

        # --- missing_skills_analysis ---
        missing_skill_items: list[MissingSkillItem] = []

        for skill in required_skills:
            if skill not in matched_skills:
                missing_skill_items.append(
                    MissingSkillItem(
                        skill_name=skill,
                        importance_score=3,
                        importance_confidence=1.0,
                        source_in_jd="required_skills",
                    )
                )

        for comp in competencies:
            if comp not in matched_competencies:
                missing_skill_items.append(
                    MissingSkillItem(
                        skill_name=comp,
                        importance_score=2,
                        importance_confidence=0.8,
                        source_in_jd="competencies",
                    )
                )

        missing_skills_analysis = MissingSkillsAnalysis(
            missing_skills=missing_skill_items
        )

        return job_match_report, missing_skills_analysis
