"""enrich_deterministic: assemble format/section/tone/radar + run enrichment steps."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

from .evidence import _clear_absence_evidence, _upgrade_skill_evidence
from .lookup import _skill_lookup_var
from .narrative import _align_gap_narratives, _align_summary_from_skills
from .skill_match import _needle_regex, _skill_needles
from .status import (
    _ensure_jd_skills_in_details,
    _rebuild_skill_frequencies,
    _reconcile_skill_statuses,
)

if TYPE_CHECKING:
    from ...skill_graph.lookup import SkillLookup
    from ..jd_match_analyzer import JDMatchResult


def enrich_deterministic(
    result: "JDMatchResult",
    structured_data: dict[str, list[str]],
    jd_text: str | None,
    jd_reqs: dict | None,
    language: str = "en",
    skill_lookup: "SkillLookup | None" = None,
) -> None:
    """Add deterministic analysis: skill frequencies, format, sections, tone, radar.

    Skill synonym / alias knowledge comes only from *skill_lookup* (Skill Graph).
    This layer verifies LLM evidence, relocates quotes, and aligns missing/thin status.
    """
    from ..jd_match_analyzer import (
        ContentIssue,
        FormatCheck,
        RadarScores,
        SectionPresence,
        SkillFrequency,
        ToneAnalysis,
    )

    token = _skill_lookup_var.set(skill_lookup) if skill_lookup is not None else None
    try:
        cv_text = " ".join(
            e for entries in structured_data.values() for e in entries
        ).lower()

        # 1. Skill Frequency Table
        if jd_reqs:
            required = jd_reqs.get("required_skills", [])
            nice = jd_reqs.get("nice_to_have_skills", [])
            all_jd_skills = [(s, True) for s in required] + [(s, False) for s in nice]

            jd_full = (jd_text or "").lower()
            freqs: list[SkillFrequency] = []
            for skill_name, is_req in all_jd_skills:
                needles = _skill_needles(skill_name)
                jd_count = sum(len(_needle_regex(n).findall(jd_full)) for n in needles)
                cv_count = sum(len(_needle_regex(n).findall(cv_text)) for n in needles)
                status = "matched" if cv_count > 0 else "missing"
                freqs.append(SkillFrequency(
                    skill_name=skill_name,
                    jd_count=max(jd_count, 1),
                    cv_count=cv_count,
                    is_required=is_req,
                    status=status,
                ))
            result.skill_frequencies = freqs

        # 2. Format Check
        experience = structured_data.get("experience", [])
        all_text = " ".join(e for entries in structured_data.values() for e in entries)
        word_count = len(all_text.split())

        date_patterns = re.findall(r'\d{4}[-/]\d{2}|\w+ \d{4}|\d{2}/\d{4}', all_text)
        date_consistent = len(set(type(d) for d in date_patterns)) <= 2 if date_patterns else True

        pages = 1 if word_count < 700 else (2 if word_count < 1400 else 3)
        length_ok = pages <= 2

        bullets_with_verbs = sum(
            1 for e in experience
            if e and e.split()[0][0].isupper() and len(e) > 20
        )
        bullet_quality = "good" if bullets_with_verbs >= len(experience) * 0.7 else (
            "fair" if bullets_with_verbs >= len(experience) * 0.4 else "poor"
        )

        result.format_check = FormatCheck(
            date_format_consistent=date_consistent,
            cv_length_appropriate=length_ok,
            bullet_points_quality=bullet_quality,
            cv_pages=pages,
            date_format_note="Date formats are consistent." if date_consistent else "Inconsistent date formats detected.",
            length_note=f"CV is ~{pages} page(s), appropriate for the experience level." if length_ok else f"CV is {pages} pages, consider condensing.",
            bullets_note="Bullet points start with action verbs." if bullet_quality == "good" else "Consider starting bullets with strong action verbs.",
        )

        # 3. Section Presence
        has_contact = bool(structured_data.get("contact", []))
        has_summary = bool(structured_data.get("summary", []))
        has_experience = bool(structured_data.get("experience", []))
        has_education = bool(structured_data.get("education", []))
        has_skills = bool(structured_data.get("skills", []))
        has_projects = bool(structured_data.get("projects", []))

        missing: list[str] = []
        if not has_summary:
            missing.append("Summary/Objective")
        if not has_experience:
            missing.append("Experience")
        if not has_education:
            missing.append("Education")
        if not has_skills:
            missing.append("Skills")

        result.section_presence = SectionPresence(
            contact_info=has_contact or True,
            job_title=has_summary,
            summary=has_summary,
            experience=has_experience,
            education=has_education,
            skills=has_skills,
            projects=has_projects,
            certifications=False,
            missing_sections=missing,
            note="All essential sections present." if not missing else f"Missing: {', '.join(missing)}",
        )

        # 4. Tone Analysis
        buzzwords = [
            "team player", "hard worker", "go-getter", "think outside the box",
            "synergy", "self-starter", "dynamic", "guru", "ninja", "rockstar",
            "passionate", "motivated", "detail-oriented",
        ]
        found_buzz = [b for b in buzzwords if b in cv_text]

        result.tone_analysis = ToneAnalysis(
            tone_match=True,
            detected_tones=["professional", "technical"],
            buzzwords_found=found_buzz,
            tone_note="No cliché buzzwords detected." if not found_buzz else f"Consider removing: {', '.join(found_buzz)}",
        )

        # 5. Content Issues (quantifiable check)
        content_issues: list[ContentIssue] = []
        for entry in experience:
            if not re.search(r'\d+', entry) and len(entry) > 30:
                content_issues.append(ContentIssue(
                    issue_type="quantifiable",
                    original_text=entry[:120],
                    explanation="This bullet lacks quantifiable results (numbers, percentages, metrics).",
                    suggested_fix="Add measurable impact, e.g., 'Reduced load time by 40%' or 'Served 10K daily users'.",
                ))
        result.content_issues = content_issues[:5]

        # 6. Radar Scores
        skills_pct = result.skills_score.score
        format_pct = 100 if (date_consistent and length_ok and bullet_quality == "good") else (
            70 if bullet_quality == "fair" else 50
        )
        sections_pct = int((6 - len(missing)) / 6 * 100)
        style_pct = 100 if not found_buzz else max(50, 100 - len(found_buzz) * 15)
        content_pct = max(30, 100 - len(content_issues) * 20)

        result.radar_scores = RadarScores(
            content=content_pct,
            skills=skills_pct,
            format=format_pct,
            sections=sections_pct,
            style=style_pct,
        )

        # Ensure every JD required/nice skill has a skill_details row (LLM often omits).
        _ensure_jd_skills_in_details(result, jd_reqs)
        _upgrade_skill_evidence(result, structured_data, language=language)
        _clear_absence_evidence(result)
        _reconcile_skill_statuses(result, structured_data, jd_reqs, language=language)
        # Frequencies must use the same graph needles + post-reconcile truth.
        _rebuild_skill_frequencies(result, structured_data, jd_text, jd_reqs)
        _align_gap_narratives(result, language=language)
        _align_summary_from_skills(result, language=language)
    finally:
        if token is not None:
            _skill_lookup_var.reset(token)
