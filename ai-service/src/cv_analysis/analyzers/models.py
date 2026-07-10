"""Data models for Stage 2 analyzer outputs."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum


class WeaknessCode(str, Enum):
    """Strictly-typed weakness codes for deterministic Stage 3 filtering."""

    MISSING_QUANTIFIABLE_METRIC = "MISSING_QUANTIFIABLE_METRIC"
    WEAK_ACTION_VERB = "WEAK_ACTION_VERB"
    VAGUE_DESCRIPTION = "VAGUE_DESCRIPTION"
    MISSING_SKILL_CONTEXT = "MISSING_SKILL_CONTEXT"
    BURIED_ACHIEVEMENT = "BURIED_ACHIEVEMENT"
    INCONSISTENT_FORMAT = "INCONSISTENT_FORMAT"
    GENERIC_SUMMARY = "GENERIC_SUMMARY"
    KEYWORD_MISMATCH = "KEYWORD_MISMATCH"
    SKILL_WITHOUT_EVIDENCE = "SKILL_WITHOUT_EVIDENCE"
    MISSING_COMPANY_NAME = "MISSING_COMPANY_NAME"
    PASSIVE_LANGUAGE = "PASSIVE_LANGUAGE"
    DENSE_PARAGRAPH = "DENSE_PARAGRAPH"


@dataclass
class WeaknessItem:
    """A single weakness detected in a section."""

    code: WeaknessCode
    entry_id: str  # "experience_01", "project_02", "summary", "skills"
    original_text: str  # Exact quote from CV (max 300 chars)
    suggestion: str  # Actionable fix (max 200 chars)
    severity: str = "minor"  # "critical" | "major" | "minor"


@dataclass
class SectionAnalysis:
    """Analysis result for a single experience/project entry."""

    entry_id: str
    strengths: list[str] = field(default_factory=list)
    weaknesses: list[WeaknessItem] = field(default_factory=list)
    skills_demonstrated: list[str] = field(default_factory=list)


@dataclass
class SummaryResult:
    """Analysis of the summary section + CV type classification."""

    cv_type: str  # "PROJECT_BASED" | "EXPERIENCE_BASED"
    quality_rating: str  # "poor" | "fair" | "good" | "excellent"
    weaknesses: list[WeaknessItem] = field(default_factory=list)
    suggestions: list[str] = field(default_factory=list)


@dataclass
class SkillClassification:
    """Classification of a single skill."""

    skill_name: str
    status: str  # "well_evidenced" | "unsupported" | "implicit"
    evidence_text: str = ""  # Source text proving skill
    reasoning: str = ""


@dataclass
class SkillsResult:
    """Skills evaluation result."""

    well_evidenced: list[SkillClassification] = field(default_factory=list)
    unsupported: list[SkillClassification] = field(default_factory=list)
    implicit: list[SkillClassification] = field(default_factory=list)


@dataclass
class ATSResult:
    """ATS compatibility scores."""

    structure_score: int = 0
    readability_score: int = 0
    keyword_coverage_score: int = 0
    commentary: str = ""
