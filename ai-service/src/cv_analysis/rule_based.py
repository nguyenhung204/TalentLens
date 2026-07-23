"""Deterministic CV analysis that does not require LLM inference."""

from __future__ import annotations

import re
from datetime import date
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .skill_graph import SkillNormalizer

from .models import (
    AnalysisConfidenceResult,
    ConfidenceFactors,
    CVCompletenessReport,
    EmploymentGap,
    EvidenceReference,
    FlaggedEntry,
    QuantifiableAchievementResult,
    SkillAssessment,
    SkillsAnalysisResult,
)


# Section header patterns for detecting sections in extracted text
_SECTION_HEADER_PATTERNS: dict[str, re.Pattern[str]] = {
    "contact_info": re.compile(
        r"\b(contact\s*(info(rmation)?)?|phone|email|address|linkedin)\b",
        re.IGNORECASE,
    ),
    "summary": re.compile(
        r"\b(summary|objective|profile|about\s*me|professional\s*summary)\b",
        re.IGNORECASE,
    ),
    "skills": re.compile(
        r"\b(skills|technical\s*skills|core\s*competencies|technologies)\b",
        re.IGNORECASE,
    ),
    "experience": re.compile(
        r"\b(experience|work\s*experience|employment|professional\s*experience|work\s*history)\b",
        re.IGNORECASE,
    ),
    "education": re.compile(
        r"\b(education|academic|qualifications|degrees?|university|college)\b",
        re.IGNORECASE,
    ),
    "projects": re.compile(
        r"\b(projects|personal\s*projects|portfolio|side\s*projects)\b",
        re.IGNORECASE,
    ),
}

_SECTION_NAMES = ["contact_info", "summary", "skills", "experience", "education", "projects"]


class RuleBasedAnalyzers:
    """Deterministic CV analysis that does not require LLM inference."""

    @staticmethod
    def compute_completeness(
        structured_data: dict[str, list[str]],
        extracted_text: str,
    ) -> CVCompletenessReport:
        """Determine presence of standard CV sections and report completeness."""
        section_presence: dict[str, bool] = {}

        for section in _SECTION_NAMES:
            in_structured = bool(structured_data.get(section))
            in_text = bool(_SECTION_HEADER_PATTERNS[section].search(extracted_text))
            section_presence[section] = in_structured or in_text

        missing_sections = [
            section for section in _SECTION_NAMES if not section_presence[section]
        ]

        all_present = len(missing_sections) == 0
        completeness_status = "complete" if all_present else "incomplete"

        return CVCompletenessReport(
            contact_info=section_presence["contact_info"],
            summary=section_presence["summary"],
            skills=section_presence["skills"],
            experience=section_presence["experience"],
            education=section_presence["education"],
            projects=section_presence["projects"],
            completeness_status=completeness_status,
            missing_sections=missing_sections,
        )

    @staticmethod
    def estimate_total_experience_years(entries: list[str]) -> float | None:
        """Estimate total years of professional experience from date ranges.

        Merges overlapping/adjacent ranges (e.g. concurrent roles) before
        summing so overlapping employment isn't double-counted. Returns None
        when no month-level date information is available.
        """
        ranges = _parse_date_ranges_from_headers(entries)
        if not ranges:
            legacy = _parse_date_ranges(entries)
            if not legacy:
                return None
            ranges = [("", s, e) for s, e in legacy]

        intervals = sorted((s, e) for _, s, e in ranges)
        merged: list[list[date]] = []
        for start, end in intervals:
            if merged and start <= merged[-1][1]:
                if end > merged[-1][1]:
                    merged[-1][1] = end
            else:
                merged.append([start, end])

        total_months = sum(_months_between(s, e) for s, e in merged)
        if total_months <= 0:
            return None
        return round(total_months / 12.0, 1)

    @staticmethod
    def extract_years_mentioned(texts: list[str]) -> float | None:
        """Extract a required years-of-experience figure mentioned in text.

        Tries a range ("3-5 years" -> 3), "N+ years", "at least N years", then
        a bare "N years" mention, in that priority order. Returns None when no
        year figure is found — callers must not invent a value.
        """
        combined = " ".join(t for t in texts if t)
        if not combined:
            return None
        m = _YEARS_RANGE.search(combined)
        if m:
            return float(m.group(1))
        m = _YEARS_PLUS.search(combined)
        if m:
            return float(m.group(1))
        m = _YEARS_MIN.search(combined)
        if m:
            return float(m.group(1))
        m = _YEARS_SIMPLE.search(combined)
        if m:
            return float(m.group(1))
        return None

    @staticmethod
    def compute_confidence(
        structured_data: dict[str, list[str]],
        extracted_text: str,
    ) -> AnalysisConfidenceResult:
        """Compute overall analysis confidence from CV data quantity and quality.

        Derives confidence from parseable sections count, total word count,
        presence of date ranges, and description specificity.
        """
        # Count parseable sections (non-empty keys in structured_data or detected from text)
        parseable_sections_count = 0
        for section in _SECTION_NAMES:
            in_structured = bool(structured_data.get(section))
            in_text = bool(_SECTION_HEADER_PATTERNS[section].search(extracted_text))
            if in_structured or in_text:
                parseable_sections_count += 1

        # Count total words across extracted_text and all structured_data values
        total_word_count = len(extracted_text.split())
        for entries in structured_data.values():
            for entry in entries:
                total_word_count += len(entry.split())

        # Check for date ranges (month/year patterns in experience entries)
        experience_entries = structured_data.get("experience", [])
        has_date_ranges = _has_any_date_range(experience_entries, extracted_text)

        # Calculate description specificity (ratio of entries with > 20 words)
        description_specificity = _compute_description_specificity(structured_data)

        # Compute confidence score using weighted formula
        # Base: sections_count (0-6 mapped to 0.0-0.4)
        sections_contribution = min(parseable_sections_count / 6.0, 1.0) * 0.4

        # Word count contribution (0-1000+ words mapped to 0.0-0.3)
        word_contribution = min(total_word_count / 1000.0, 1.0) * 0.3

        # Date ranges bonus (0.15 if True)
        date_contribution = 0.15 if has_date_ranges else 0.0

        # Description specificity contribution (0.0-0.15)
        specificity_contribution = description_specificity * 0.15

        overall_confidence = (
            sections_contribution
            + word_contribution
            + date_contribution
            + specificity_contribution
        )

        # Clamp to [0.0, 1.0]
        overall_confidence = max(0.0, min(1.0, overall_confidence))

        factors = ConfidenceFactors(
            parseable_sections_count=parseable_sections_count,
            total_word_count=total_word_count,
            has_date_ranges=has_date_ranges,
            description_specificity=description_specificity,
        )

        return AnalysisConfidenceResult(
            overall_confidence=overall_confidence,
            factors=factors,
        )

    @staticmethod
    def compute_quantifiable_coverage(
        experience_entries: list[str],
    ) -> QuantifiableAchievementResult:
        """Count how many experience entries contain quantifiable data.

        Only computes the ratio — never generates candidate coaching text.
        """
        if not experience_entries:
            return QuantifiableAchievementResult(
                quantifiable_coverage_ratio=0,
                total_entries=0,
                entries_with_quantifiable=0,
                flagged_entries=[],
            )

        total_entries = len(experience_entries)
        entries_with_quantifiable = sum(
            1 for entry in experience_entries if _has_quantifiable_data(entry)
        )

        quantifiable_coverage_ratio = round(
            entries_with_quantifiable / total_entries * 100
        ) if total_entries > 0 else 0

        return QuantifiableAchievementResult(
            quantifiable_coverage_ratio=quantifiable_coverage_ratio,
            total_entries=total_entries,
            entries_with_quantifiable=entries_with_quantifiable,
            flagged_entries=[],  # No more rule-based suggestions
        )

    @staticmethod
    def detect_employment_gaps(experience_entries: list[str]) -> list[EmploymentGap]:
        """Detect gaps exceeding 6 months between consecutive employment periods.

        Only flags gaps when month-level date information is available.
        Returns an empty list when entries contain only year-level ranges.
        """
        date_ranges = _parse_date_ranges(experience_entries)
        if not date_ranges:
            return []

        # Sort by start date
        date_ranges.sort(key=lambda r: r[0])

        gaps: list[EmploymentGap] = []
        for i in range(len(date_ranges) - 1):
            end_of_current = date_ranges[i][1]
            start_of_next = date_ranges[i + 1][0]

            if start_of_next > end_of_current:
                gap_months = _months_between(end_of_current, start_of_next)
                if gap_months > 6:
                    gaps.append(
                        EmploymentGap(
                            gap_start=_format_month_year(end_of_current),
                            gap_end=_format_month_year(start_of_next),
                            gap_months=gap_months,
                        )
                    )

        return gaps

    @staticmethod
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
        combined_text_lower = " ".join(combined_descriptions).lower()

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


# --- Quantifiable achievement detection helpers ---

# Patterns that indicate quantifiable achievements
_QUANTIFIABLE_PATTERNS: list[re.Pattern[str]] = [
    # Percentages: "30%", "improved by 50%"
    re.compile(r"\d+(\.\d+)?\s*%"),
    # Currency: "$2M", "$500K", "$100,000", "€50K"
    re.compile(r"[$€£¥]\s*\d[\d,]*(\.\d+)?\s*[KMBkmb]?"),
    # Currency suffix: "2M revenue", "500K"
    re.compile(r"\d[\d,]*(\.\d+)?\s*[KMBkmb]\b"),
    # User counts: "100K DAU", "1M users", "50k customers"
    re.compile(
        r"\d[\d,]*(\.\d+)?\s*[KMBkmb]?\s*"
        r"(users|customers|clients|DAU|MAU|subscribers|downloads|visitors)",
        re.IGNORECASE,
    ),
    # Time metrics: "500ms", "2 seconds", "50ms"
    re.compile(r"\d+(\.\d+)?\s*(ms|milliseconds?|seconds?|minutes?|hours?)\b", re.IGNORECASE),
    # Performance comparisons: "from X to Y", "reduced X"
    re.compile(r"(from|reduced|decreased|improved|increased)\s+\d", re.IGNORECASE),
    # Scale metrics with "+" suffix: "600+ requests", "13+ materials", "40+ APIs"
    re.compile(r"\b\d+\+\s*\w+", re.IGNORECASE),
    # Plain numbers with context (scale metrics): "12 microservices", "3 nodes"
    re.compile(
        r"\b\d{1,}[\d,]*[-\s]+"
        r"(users|customers|clients|requests|transactions|engineers|developers|"
        r"team\s*members|employees|projects|servers|services|microservices|"
        r"endpoints|APIs|nodes|categories|materials|modules|containers|"
        r"certificates|reports|pipelines|clusters|regions|accounts|"
        r"service|api|node|server|database)\w*\b",
        re.IGNORECASE,
    ),
    # Multipliers: "2x", "3x faster", "10x improvement"
    re.compile(r"\b\d+(\.\d+)?x\b", re.IGNORECASE),
    # Concurrent/volume: "600+ concurrent", "peak traffic"
    re.compile(r"\d+\+?\s*(concurrent|simultaneous|daily|monthly|weekly|peak)", re.IGNORECASE),
    # Number followed by tech context (catches "12 NestJS microservices", "3 DigitalOcean nodes")
    re.compile(r"\b\d+\s+\w+\s+(microservices|services|nodes|servers|instances|containers|clusters|APIs|endpoints)", re.IGNORECASE),
]

# Templates for generating "after" suggestions based on entry content
_SUGGESTION_TEMPLATES: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(r"\b(led|managed|oversaw|supervised|leading|managing)\b", re.IGNORECASE),
        "Led a team of [X] engineers, delivering [project] [Y]% ahead of schedule",
    ),
    (
        re.compile(r"\b(develop\w*|built|created|implemented|designed)\b", re.IGNORECASE),
        "Developed [feature] that improved [metric] by [X]%, serving [Y]K+ users",
    ),
    (
        re.compile(r"\b(improv\w*|optimiz\w*|enhanc\w*|refactor\w*)\b", re.IGNORECASE),
        "Optimized [system] performance by [X]%, reducing latency from [Y]ms to [Z]ms",
    ),
    (
        re.compile(r"\b(reduc\w*|decreas\w*|cut|lower\w*)\b", re.IGNORECASE),
        "Reduced [metric] by [X]%, saving $[Y]K annually",
    ),
    (
        re.compile(r"\b(increas\w*|grew|boost\w*|rais\w*|expand\w*)\b", re.IGNORECASE),
        "Increased [metric] by [X]%, resulting in $[Y]M additional revenue",
    ),
    (
        re.compile(r"\b(maintain\w*|support\w*|monitor\w*)\b", re.IGNORECASE),
        "Maintained [X] production services with [Y]% uptime serving [Z]K daily users",
    ),
    (
        re.compile(r"\b(migrat\w*|transition\w*|convert\w*)\b", re.IGNORECASE),
        "Migrated [X] services to [platform], reducing infrastructure costs by [Y]%",
    ),
]

_DEFAULT_AFTER_SUGGESTION = (
    "Added quantifiable metrics: e.g., "
    "'Contributed to [project] that achieved [X]% improvement in [metric]'"
)


def _has_quantifiable_data(entry: str) -> bool:
    """Check if an entry contains any quantifiable achievement pattern."""
    return any(pattern.search(entry) for pattern in _QUANTIFIABLE_PATTERNS)


def _is_achievement_entry(entry: str) -> bool:
    """Check if an entry contains achievement content worth analyzing.

    Accepts full job blocks (header + bullets combined) since LLM extraction
    produces entries like that. Only rejects pure headers, short titles, and summaries.
    """
    stripped = entry.strip()
    if len(stripped) < 30:
        return False

    # Pure short header (under 120 chars with | and date)
    if "|" in stripped and re.search(r"\d{1,2}/\d{4}", stripped) and len(stripped) < 120:
        return False

    words = stripped.split()
    if len(words) <= 5:
        return False

    # Contact info only
    if re.search(r"@[\w.-]+\.\w+", stripped) and len(words) < 10:
        return False
    if re.search(r"https?://", stripped) and len(words) < 8:
        return False

    # Summary/objective paragraph
    if re.search(r"\b(passionate about|eager to|proven track record|years? of experience|seeking|objective)\b", stripped, re.IGNORECASE) and len(stripped) > 150:
        return False

    # Long entry (multi-sentence job block) — always accept
    if len(stripped) > 100:
        return True

    # Short entry: must have verb-like content
    return bool(re.search(r"\b\w+(ed|ing|ized|ated)\b", stripped, re.IGNORECASE))


def _generate_after_example(entry: str) -> str:
    """Placeholder — actual recommendations come from LLM, not rule-based.

    This is only used as fallback when LLM is unavailable.
    """
    return "Bổ sung context cụ thể phù hợp với loại công việc này"


# --- Skills evidence classification helpers ---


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


# Header date pattern: "M/YYYY" or "MM/YYYY" appearing near the start of an entry
_HEADER_DATE_RANGE = re.compile(
    r"(\d{1,2}/\d{4})\s*[-\u2013\u2014]\s*(\d{1,2}/\d{4}|[Pp]resent|[Cc]urrent|[Nn]ow)"
)

# Also try "Month YYYY - Month YYYY" in header
_HEADER_WORD_DATE_RANGE = re.compile(
    r"([A-Za-z]+\s+\d{4})\s*[-\u2013\u2014]\s*([A-Za-z]+\s+\d{4}|[Pp]resent|[Cc]urrent|[Nn]ow)"
)


def _parse_date_ranges_from_headers(
    entries: list[str],
) -> list[tuple[str, date, date]]:
    """Parse date ranges from the header portion of experience entries.

    Handles entries like:
    - "Company | Role | 7/2025 - 4/2026. Did X. Did Y."
    - "Company | Role | Jan 2023 - Present. Built microservices..."

    Returns list of (full_entry_text, start_date, end_date).
    """
    results: list[tuple[str, date, date]] = []
    has_any_match = False

    for entry in entries:
        # Try to find date range in the first 200 chars (header area)
        header_portion = entry[:200]
        start_date: date | None = None
        end_date: date | None = None

        # Try slash format: "7/2025 - 4/2026"
        m = _HEADER_DATE_RANGE.search(header_portion)
        if m:
            start_date = _parse_month_year(m.group(1))
            end_date = _parse_month_year(m.group(2))

        # Try word format: "Jan 2023 - Present"
        if not (start_date and end_date):
            m2 = _HEADER_WORD_DATE_RANGE.search(header_portion)
            if m2:
                start_date = _parse_month_year(m2.group(1))
                end_date = _parse_month_year(m2.group(2))

        # Fallback: try the old range separator approach on whole entry
        if not (start_date and end_date):
            parts = _RANGE_SEP.split(entry, maxsplit=1)
            if len(parts) == 2:
                start_date = _parse_month_year(parts[0])
                end_date = _parse_month_year(parts[1])

        if start_date and end_date and start_date <= end_date:
            has_any_match = True
            results.append((entry, start_date, end_date))

    if not has_any_match:
        return []

    return results


# --- Employment gap detection helpers ---

_MONTH_NAMES: dict[str, int] = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "september": 9, "sept": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

# Pattern: "Jan 2020", "January 2020"
_MONTH_WORD_YEAR = re.compile(
    r"\b([A-Za-z]+)\s+(\d{4})\b"
)

# Pattern: "2020-01", "2022-03"
_ISO_MONTH_YEAR = re.compile(
    r"\b(\d{4})-(\d{1,2})\b"
)

# Pattern: "01/2020", "03/2022"
_SLASH_MONTH_YEAR = re.compile(
    r"\b(\d{1,2})/(\d{4})\b"
)

# Pattern for year-only: matches "2020" standalone
_YEAR_ONLY = re.compile(r"\b(\d{4})\b")

# Pattern: "Present" or "Current"
_PRESENT_PATTERN = re.compile(r"\b(present|current|now)\b", re.IGNORECASE)

# Range separator pattern: requires at least one space around hyphen to avoid
# splitting inside ISO dates like "2020-01"
_RANGE_SEP = re.compile(r"\s+[-\u2013\u2014]\s+|\s+to\s+", re.IGNORECASE)

# --- Years-of-experience mention patterns (for JD requirement extraction) ---
_YEARS_RANGE = re.compile(r"\b(\d+)\s*[-\u2013\u2014]\s*(\d+)\s*\+?\s*years?\b", re.IGNORECASE)
_YEARS_PLUS = re.compile(r"\b(\d+)\s*\+\s*years?\b", re.IGNORECASE)
_YEARS_MIN = re.compile(r"\b(?:at least|minimum of|min\.?)\s*(\d+)\s*years?\b", re.IGNORECASE)
_YEARS_SIMPLE = re.compile(r"\b(\d+)\s*years?\b", re.IGNORECASE)


def _parse_month_year(text: str) -> date | None:
    """Parse a single month/year token into a date (first of month)."""
    text = text.strip()

    # Check for "Present" / "Current"
    if _PRESENT_PATTERN.match(text):
        today = date.today()
        return date(today.year, today.month, 1)

    # Try "Jan 2020" or "January 2020"
    m = _MONTH_WORD_YEAR.search(text)
    if m:
        month_str = m.group(1).lower()
        year = int(m.group(2))
        month = _MONTH_NAMES.get(month_str)
        if month and 1900 <= year <= 2100:
            return date(year, month, 1)

    # Try "2020-01"
    m = _ISO_MONTH_YEAR.search(text)
    if m:
        year = int(m.group(1))
        month = int(m.group(2))
        if 1 <= month <= 12 and 1900 <= year <= 2100:
            return date(year, month, 1)

    # Try "01/2020"
    m = _SLASH_MONTH_YEAR.search(text)
    if m:
        month = int(m.group(1))
        year = int(m.group(2))
        if 1 <= month <= 12 and 1900 <= year <= 2100:
            return date(year, month, 1)

    return None


def _has_month_level_date(text: str) -> bool:
    """Check if text contains at least one month-level date (not just a year)."""
    if _PRESENT_PATTERN.search(text):
        return True
    if _MONTH_WORD_YEAR.search(text):
        word_match = _MONTH_WORD_YEAR.search(text)
        if word_match and word_match.group(1).lower() in _MONTH_NAMES:
            return True
    if _ISO_MONTH_YEAR.search(text):
        return True
    if _SLASH_MONTH_YEAR.search(text):
        return True
    return False


def _parse_date_ranges(entries: list[str]) -> list[tuple[date, date]]:
    """Parse date ranges from experience entries.

    Returns empty list if any entry has only year-level dates (no month info).
    """
    if not entries:
        return []

    # First pass: check if ALL date-range entries have month-level dates
    has_any_date_range = False
    all_month_level = True

    for entry in entries:
        parts = _RANGE_SEP.split(entry, maxsplit=1)
        if len(parts) == 2:
            start_text, end_text = parts[0], parts[1]
            start_has_year = bool(_YEAR_ONLY.search(start_text))
            end_has_year = bool(_YEAR_ONLY.search(end_text)) or bool(
                _PRESENT_PATTERN.search(end_text)
            )
            if start_has_year and end_has_year:
                has_any_date_range = True
                if not _has_month_level_date(start_text) or not _has_month_level_date(end_text):
                    all_month_level = False

    if not has_any_date_range:
        return []

    if not all_month_level:
        return []

    # Second pass: parse actual dates
    ranges: list[tuple[date, date]] = []
    for entry in entries:
        parts = _RANGE_SEP.split(entry, maxsplit=1)
        if len(parts) == 2:
            start_date = _parse_month_year(parts[0])
            end_date = _parse_month_year(parts[1])
            if start_date and end_date and start_date <= end_date:
                ranges.append((start_date, end_date))

    return ranges


def _months_between(d1: date, d2: date) -> int:
    """Calculate the number of months between two dates."""
    return (d2.year - d1.year) * 12 + (d2.month - d1.month)


def _format_month_year(d: date) -> str:
    """Format a date as 'Month YYYY' (e.g., 'June 2020')."""
    return d.strftime("%B %Y")


# --- Confidence scoring helpers ---


def _has_any_date_range(experience_entries: list[str], extracted_text: str) -> bool:
    """Check if experience entries or extracted text contain month/year date ranges."""
    all_text = " ".join(experience_entries) + " " + extracted_text
    # Look for month/year patterns indicating date ranges
    if _MONTH_WORD_YEAR.search(all_text):
        word_match = _MONTH_WORD_YEAR.search(all_text)
        if word_match and word_match.group(1).lower() in _MONTH_NAMES:
            return True
    if _ISO_MONTH_YEAR.search(all_text):
        return True
    if _SLASH_MONTH_YEAR.search(all_text):
        return True
    return False


def _compute_description_specificity(structured_data: dict[str, list[str]]) -> float:
    """Compute ratio of entries with detailed descriptions (> 20 words)."""
    total_entries = 0
    detailed_entries = 0

    for entries in structured_data.values():
        for entry in entries:
            total_entries += 1
            if len(entry.split()) > 20:
                detailed_entries += 1

    if total_entries == 0:
        return 0.0

    return detailed_entries / total_entries


# --- Confidence computation helpers ---


def _has_any_date_range(experience_entries: list[str], extracted_text: str) -> bool:
    """Check if any experience entry or extracted text contains month-level date ranges."""
    all_text = " ".join(experience_entries) + " " + extracted_text
    # Look for month-level dates (not just years)
    if _MONTH_WORD_YEAR.search(all_text):
        for m in _MONTH_WORD_YEAR.finditer(all_text):
            if m.group(1).lower() in _MONTH_NAMES:
                return True
    if _ISO_MONTH_YEAR.search(all_text):
        return True
    if _SLASH_MONTH_YEAR.search(all_text):
        return True
    return False


def _compute_description_specificity(structured_data: dict[str, list[str]]) -> float:
    """Compute ratio of entries with > 20 words (indicates detailed descriptions)."""
    all_entries: list[str] = []
    for entries in structured_data.values():
        all_entries.extend(entries)

    if not all_entries:
        return 0.0

    detailed_count = sum(1 for entry in all_entries if len(entry.split()) > 20)
    return detailed_count / len(all_entries)
