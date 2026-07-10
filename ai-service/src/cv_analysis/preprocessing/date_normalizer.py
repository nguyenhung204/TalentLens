"""Date normalization — regex-based, no LLM."""

from __future__ import annotations

import re

from .models import DateIssue

# Common date patterns in CVs
_DATE_PATTERNS = [
    # MM/YYYY or M/YYYY
    re.compile(r'\b(\d{1,2})/(\d{4})\b'),
    # MM-YYYY or M-YYYY
    re.compile(r'\b(\d{1,2})-(\d{4})\b'),
    # YYYY-MM
    re.compile(r'\b(\d{4})-(\d{1,2})\b'),
    # Month YYYY (e.g., "Jan 2024", "January 2024")
    re.compile(r'\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{4})\b', re.IGNORECASE),
    # YYYY only
    re.compile(r'\b(20\d{2})\b'),
]

# Pattern to detect date ranges
_RANGE_PATTERN = re.compile(
    r'(\d{1,2}/\d{4}|\d{1,2}-\d{4}|\d{4}-\d{1,2})\s*[-–—]\s*'
    r'(\d{1,2}/\d{4}|\d{1,2}-\d{4}|\d{4}-\d{1,2}|present|current|now|nay)',
    re.IGNORECASE,
)


def detect_date_issues(entries: list[str], section_prefix: str = "entry") -> list[DateIssue]:
    """Detect actual date formatting inconsistencies across entries.

    Only flags REAL inconsistencies — different formats used across entries.
    Does NOT flag MM/YYYY as "non-standard" (it IS standard for CVs).
    """
    issues: list[DateIssue] = []
    formats_found: dict[str, str] = {}  # entry_id → format_type

    for i, entry in enumerate(entries):
        entry_id = f"{section_prefix}_{i:02d}"
        ranges = _RANGE_PATTERN.findall(entry)

        if not ranges:
            continue

        # Detect format type for this entry
        for start_date, _ in ranges:
            if re.match(r'\d{1,2}/\d{4}', start_date):
                fmt = "MM/YYYY"
            elif re.match(r'\d{1,2}-\d{4}', start_date):
                fmt = "MM-YYYY"
            elif re.match(r'\d{4}-\d{1,2}', start_date):
                fmt = "YYYY-MM"
            else:
                fmt = "other"

            formats_found[entry_id] = fmt
            break

    # Only flag if MULTIPLE different formats are used across entries
    unique_formats = set(formats_found.values())
    if len(unique_formats) > 1:
        for entry_id, fmt in formats_found.items():
            issues.append(DateIssue(
                location=entry_id,
                raw_text=f"Format: {fmt}",
                issue="inconsistent_format_across_entries",
            ))

    return issues
