"""Data models for Stage 1 preprocessing output."""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class DateIssue:
    """A date formatting inconsistency detected by code."""

    location: str  # "experience_01", "project_02"
    raw_text: str  # The original date string
    issue: str  # "inconsistent_format", "missing_end_date"


@dataclass
class SectionContext:
    """An isolated section entry for Stage 2 analysis."""

    entry_id: str  # "experience_01", "project_02"
    section_type: str  # "experience" | "project"
    raw_text: str  # Full text of this entry only
    title: str  # Job title or project name
    date_range: str  # Normalized date range or empty
    technologies: list[str] = field(default_factory=list)  # Tech mentioned in this entry


@dataclass
class SectionPresence:
    """Deterministic record of which CV sections ACTUALLY exist.

    Set by Stage 1 code (regex on raw text + structured_data keys).
    Stage 3 uses this as the SINGLE SOURCE OF TRUTH to purge any
    LLM hallucinations about sections that don't exist.

    A section is considered "present" if:
    - The structured_data has non-empty entries for that key, AND
    - Those entries pass validation (not just misclassified header text)
    """

    has_contact: bool = False
    has_summary: bool = False
    has_skills: bool = False
    has_experience: bool = False
    has_education: bool = False
    has_projects: bool = False
    has_achievements: bool = False  # "Awards", "Achievements", "Certifications"
    has_publications: bool = False
    has_volunteer: bool = False

    @property
    def present_sections(self) -> set[str]:
        """Return set of section names that are confirmed present."""
        sections: set[str] = set()
        if self.has_contact:
            sections.add("contact")
        if self.has_summary:
            sections.add("summary")
        if self.has_skills:
            sections.add("skills")
        if self.has_experience:
            sections.add("experience")
        if self.has_education:
            sections.add("education")
        if self.has_projects:
            sections.add("projects")
        if self.has_achievements:
            sections.add("achievements")
        if self.has_publications:
            sections.add("publications")
        if self.has_volunteer:
            sections.add("volunteer")
        return sections

    @property
    def absent_sections(self) -> set[str]:
        """Return set of section names that are confirmed ABSENT."""
        all_possible = {"contact", "summary", "skills", "experience",
                        "education", "projects", "achievements",
                        "publications", "volunteer"}
        return all_possible - self.present_sections


@dataclass
class PreprocessedCV:
    """Output of Stage 1 — cleaned, structured, ready for Stage 2."""

    language: str  # "en" | "vi"
    target_role: str  # Detected from title/summary
    skills: list[str]  # Cleaned skill names only
    experience_sections: list[SectionContext] = field(default_factory=list)
    project_sections: list[SectionContext] = field(default_factory=list)
    summary: str = ""
    education: list[str] = field(default_factory=list)
    contact_info: list[str] = field(default_factory=list)
    date_issues: list[DateIssue] = field(default_factory=list)
    raw_experience_text: str = ""  # Full text for skills_evaluator
    raw_projects_text: str = ""  # Full text for skills_evaluator
    raw_full_text: str = ""  # Complete CV text
    quantifiable_total: int = 0  # Total entries checked
    quantifiable_count: int = 0  # Entries with metrics
    quantifiable_ratio: int = 0  # 0-100 percentage

    # SINGLE SOURCE OF TRUTH for what sections this CV actually contains.
    # Stage 3 uses this to purge LLM hallucinations.
    section_presence: SectionPresence = field(default_factory=SectionPresence)
