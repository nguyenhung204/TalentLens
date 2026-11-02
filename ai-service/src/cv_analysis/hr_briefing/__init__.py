"""HR briefing: parse LLM output, enrich with rule signals (CV vs JD fit).

Package split of the former ``hr_briefing.py``; public API is unchanged
(``build_hr_briefing``, ``enrich_hr_briefing``, ``parse_hr_briefing_from_llm``).
"""

from __future__ import annotations

from .briefing import build_hr_briefing, enrich_hr_briefing
from .parse import parse_hr_briefing_from_llm

__all__ = ["build_hr_briefing", "enrich_hr_briefing", "parse_hr_briefing_from_llm"]
