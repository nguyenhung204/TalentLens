"""Skill evidence classification rules for CV analysis."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

from ..models import EvidenceReference, SkillAssessment, SkillsAnalysisResult
from .experience import (
    _RANGE_SEP,
    _months_between,
    _parse_date_ranges,
    _parse_date_ranges_from_headers,
    _parse_month_year,
)

if TYPE_CHECKING:
    from ..skill_graph import SkillNormalizer

def classify_skills_evidence(
    skills: list[str],
    experience: list[str],
    projects: list[str],
    normalizer: SkillNormalizer | None = None,
) -> SkillsAnalysisResult:
    """Cross-reference skills with experience/project descriptions.

    Classifies each skill as well-evidenced, unsupported, or implicit.
    Computes experience_duration when month/year dates are available.
    """
    combined_descriptions = experience + projects
    well_evidenced: list[SkillAssessment] = []
    unsupported: list[SkillAssessment] = []
    implicit: list[SkillAssessment] = []

    skills_lower = {s.lower() for s in skills}

    if not skills:
        # No explicit skills list: derive all from experience/projects as implicit
        implicit = _extract_implicit_skills(combined_descriptions, set(), normalizer)
        experience_duration = _compute_experience_duration(experience, implicit, normalizer)
        return SkillsAnalysisResult(
            well_evidenced=[],
            unsupported=[],
            implicit=implicit,
            experience_duration=experience_duration,
        )

    # Classify each explicit skill
    for skill in skills:
        skill_lower = skill.lower()
        matching_sources = _find_skill_in_descriptions(
            skill_lower, combined_descriptions, normalizer
        )

        if matching_sources:
            evidence = [
                EvidenceReference(
                    evidence_type="experience_entry"
                    if source in experience
                    else "project_description",
                    source_text=source[:300],
                    conclusion_reference=f"Skill '{skill}' is well-evidenced",
                    evidence_status="sufficient",
                )
                for source in matching_sources
            ]
            well_evidenced.append(
                SkillAssessment(
                    skill_name=skill,
                    classification="well-evidenced",
                    evidence=evidence,
                )
            )
        else:
            evidence = [
                EvidenceReference(
                    evidence_type="skill_listing",
                    source_text=skill[:300],
                    conclusion_reference=f"Skill '{skill}' has no supporting evidence",
                    evidence_status="insufficient_evidence",
                )
            ]
            unsupported.append(
                SkillAssessment(
                    skill_name=skill,
                    classification="unsupported",
                    evidence=evidence,
                )
            )

    # Scan for implicit skills not in explicit list
    implicit = _extract_implicit_skills(combined_descriptions, skills_lower, normalizer)

    # Compute experience duration from date ranges if month-level dates available
    all_classified = well_evidenced + implicit
    experience_duration = _compute_experience_duration(experience, all_classified, normalizer)

    return SkillsAnalysisResult(
        well_evidenced=well_evidenced,
        unsupported=unsupported,
        implicit=implicit,
        experience_duration=experience_duration,
    )


def _find_skill_in_descriptions(
    skill_lower: str, descriptions: list[str], normalizer: SkillNormalizer | None = None,
) -> list[str]:
    """Find descriptions that mention the skill (case-insensitive).

    Uses SkillNormalizer for synonym matching AND skill implication.
    E.g., NestJS implies TypeScript, Socket.IO implies WebSocket.
    """
    matching: list[str] = []

    # Strategy 1: Normalizer-based synonym matching
    if normalizer:
        skill_id = normalizer.normalize(skill_lower)
        if skill_id:
            skill_obj = normalizer.get_skill(skill_id)
            search_terms = skill_obj.synonyms + [skill_obj.name] if skill_obj else [skill_lower]
        else:
            search_terms = [skill_lower]

        for term in search_terms:
            pattern = re.compile(re.escape(term), re.IGNORECASE)
            for desc in descriptions:
                if pattern.search(desc) and desc not in matching:
                    matching.append(desc)
            if matching:
                return matching

        # Strategy 1b: Skill implication — if any child/related skill is in text,
        # the parent skill is considered evidenced.
        # E.g., "NestJS" in text → TypeScript is evidenced (NestJS implies TypeScript)
        if skill_id:
            for desc in descriptions:
                found_ids = normalizer.extract_skills(desc)
                for found_id in found_ids:
                    if normalizer.implies_skill(found_id, skill_id):
                        if desc not in matching:
                            matching.append(desc)
                if matching:
                    return matching
    else:
        # Basic string match when no normalizer
        pattern = re.compile(re.escape(skill_lower), re.IGNORECASE)
        for desc in descriptions:
            if pattern.search(desc) and desc not in matching:
                matching.append(desc)
        if matching:
            return matching

    # Strategy 2: Partial match — split compound skill into parts and match any
    parts = re.split(r"[\s/&,.]+", skill_lower)
    significant_parts = [p for p in parts if len(p) >= 3 and p not in {"and", "the", "for", "with", "js", "css", "ts"}]

    if significant_parts:
        for part in significant_parts:
            part_pattern = re.compile(r"\b" + re.escape(part) + r"\b", re.IGNORECASE)
            for desc in descriptions:
                if part_pattern.search(desc) and desc not in matching:
                    matching.append(desc)
            if matching:
                return matching

    return matching


def _extract_implicit_skills(
    descriptions: list[str], explicit_skills_lower: set[str],
    normalizer: SkillNormalizer | None = None,
) -> list[SkillAssessment]:
    """Scan descriptions for known skills not in explicit skills list.

    Uses SkillNormalizer.extract_skills() when available,
    falls back to empty list when normalizer is None.
    """
    if not normalizer:
        return []

    combined_text = " ".join(descriptions)
    found_ids = normalizer.extract_skills(combined_text)
    implicit: list[SkillAssessment] = []

    for skill_id in found_ids:
        skill_obj = normalizer.get_skill(skill_id)
        if not skill_obj:
            continue

        # Skip skills already in the explicit list
        if skill_obj.name.lower() in explicit_skills_lower:
            continue
        if skill_id.lower() in explicit_skills_lower:
            continue
        # Also check synonyms against explicit list
        if any(syn.lower() in explicit_skills_lower for syn in skill_obj.synonyms):
            continue

        # Find source description for evidence
        source_desc = ""
        for desc in descriptions:
            if skill_obj.name.lower() in desc.lower() or any(
                syn.lower() in desc.lower() for syn in skill_obj.synonyms
            ):
                source_desc = desc
                break

        evidence = [
            EvidenceReference(
                evidence_type="experience_entry",
                source_text=source_desc[:300] if source_desc else skill_obj.name,
                conclusion_reference=f"Skill '{skill_obj.name}' demonstrated but not listed",
                evidence_status="sufficient",
            )
        ]
        implicit.append(
            SkillAssessment(
                skill_name=skill_obj.name,
                classification="implicit",
                evidence=evidence,
            )
        )

    return implicit


def _compute_experience_duration(
    experience_entries: list[str],
    evidenced_skills: list[SkillAssessment],
    normalizer: SkillNormalizer | None = None,
) -> dict[str, float] | None:
    """Compute experience duration per domain from date ranges.

    Returns None if entries have only year-level dates (no month info).
    Returns a dict mapping domain -> total years when month/year dates are available.

    Handles entries where dates appear only in the header line (e.g.,
    "Company | Role | 7/2025 - 4/2026. Did X. Did Y.") by extracting
    header dates and applying them to the full entry text.
    """
    date_ranges = _parse_date_ranges_from_headers(experience_entries)
    if not date_ranges:
        # Fallback to old-style parsing
        date_ranges_legacy = _parse_date_ranges(experience_entries)
        if not date_ranges_legacy:
            return None
        # Convert legacy format to (entry_text, start, end)
        date_ranges = []
        for entry in experience_entries:
            parts = _RANGE_SEP.split(entry, maxsplit=1)
            if len(parts) == 2:
                start_date = _parse_month_year(parts[0])
                end_date = _parse_month_year(parts[1])
                if start_date and end_date and start_date <= end_date:
                    date_ranges.append((entry, start_date, end_date))

    if not date_ranges:
        return None

    # For each domain, sum up durations of entries that mention skills in that domain
    domain_months: dict[str, float] = {}

    for entry_text, start_d, end_d in date_ranges:
        entry_lower = entry_text.lower()
        months = _months_between(start_d, end_d)
        if months < 0:
            months = 0

        # Find which domains this entry contributes to
        entry_domains: set[str] = set()
        for skill_assessment in evidenced_skills:
            skill_lower = skill_assessment.skill_name.lower()
            if skill_lower in entry_lower:
                domain = ""
                if normalizer:
                    skill_id = normalizer.normalize(skill_lower)
                    if skill_id:
                        domain = normalizer.get_domain(skill_id)
                if domain:
                    entry_domains.add(domain)

        for domain in entry_domains:
            domain_months[domain] = domain_months.get(domain, 0) + months

    # Convert months to years (rounded to 1 decimal)
    if not domain_months:
        return {}

    return {domain: round(months_val / 12.0, 1) for domain, months_val in domain_months.items()}
