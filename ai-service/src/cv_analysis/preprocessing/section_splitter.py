"""Section splitter — creates isolated SectionContext objects."""

from __future__ import annotations

import re

from .models import SectionContext


def split_sections(
    experience: list[str],
    projects: list[str],
) -> tuple[list[SectionContext], list[SectionContext]]:
    """Split experience and project entries into isolated SectionContext objects.

    Each entry gets a unique ID and extracted metadata (title, date_range, technologies).
    """
    exp_sections = [
        _parse_entry(text, f"experience_{i:02d}", "experience")
        for i, text in enumerate(experience)
    ]
    proj_sections = [
        _parse_entry(text, f"project_{i:02d}", "project")
        for i, text in enumerate(projects)
    ]
    return exp_sections, proj_sections


def _parse_entry(raw_text: str, entry_id: str, section_type: str) -> SectionContext:
    """Parse a single entry into SectionContext with metadata."""
    lines = raw_text.strip().split('\n')
    title = lines[0][:100] if lines else ""

    # Extract date range from first line
    date_match = re.search(
        r'(\d{1,2}/\d{4})\s*[-–]\s*(\d{1,2}/\d{4}|present|current|nay)',
        raw_text, re.IGNORECASE,
    )
    date_range = date_match.group(0) if date_match else ""

    # Extract technology names (capitalized words, common patterns)
    tech_pattern = re.compile(
        r'\b(?:React|Next\.js|NestJS|Node\.js|Docker|Kubernetes|PostgreSQL|'
        r'MongoDB|Redis|Kafka|Nginx|Python|TypeScript|JavaScript|Git|'
        r'ArgoCD|Helm|Prometheus|Grafana|AWS|GCP|Azure|Socket\.IO)\b',
        re.IGNORECASE,
    )
    technologies = list(set(tech_pattern.findall(raw_text)))

    return SectionContext(
        entry_id=entry_id,
        section_type=section_type,
        raw_text=raw_text,
        title=title,
        date_range=date_range,
        technologies=technologies,
    )
