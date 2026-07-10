"""Shared type imports for CV analysis modules."""

from __future__ import annotations

try:
    from extraction.jd_analyzer import JDAnalysisResult
except ImportError:
    try:
        from jd_analyzer_service import JDAnalysisResult
    except ImportError:
        # Fallback: define a minimal protocol for type checking
        from dataclasses import dataclass, field

        @dataclass
        class JDAnalysisResult:
            """Minimal JD analysis result for type compatibility."""

            required_skills: list[str] = field(default_factory=list)
            competencies: list[str] = field(default_factory=list)
            key_responsibilities: list[str] = field(default_factory=list)

__all__ = ["JDAnalysisResult"]
