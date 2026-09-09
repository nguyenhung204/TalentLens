"""Deterministic CV completeness, confidence, and achievement-quality rules."""

from __future__ import annotations

import re

from ..models import (
    AnalysisConfidenceResult,
    ConfidenceFactors,
    CVCompletenessReport,
    QuantifiableAchievementResult,
)
from .experience import has_any_date_range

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
    has_date_ranges = has_any_date_range(experience_entries, extracted_text)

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
        1 for entry in experience_entries if has_quantifiable_data(entry)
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


def has_quantifiable_data(entry: str) -> bool:
    """Check if an entry contains any quantifiable achievement pattern."""
    return any(pattern.search(entry) for pattern in _QUANTIFIABLE_PATTERNS)


def _compute_description_specificity(structured_data: dict[str, list[str]]) -> float:
    """Compute ratio of entries with > 20 words (indicates detailed descriptions)."""
    all_entries: list[str] = []
    for entries in structured_data.values():
        all_entries.extend(entries)

    if not all_entries:
        return 0.0

    detailed_count = sum(1 for entry in all_entries if len(entry.split()) > 20)
    return detailed_count / len(all_entries)
