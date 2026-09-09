"""Employment timeline and years-of-experience rules for CV analysis."""

from __future__ import annotations

import re
from datetime import date

from ..models import EmploymentGap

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


def has_any_date_range(experience_entries: list[str], extracted_text: str) -> bool:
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
