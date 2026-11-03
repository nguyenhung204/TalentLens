"""Deterministic summary / gap narrative alignment from skill_details ground truth."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

from .evidence import _ABSENCE_EVIDENCE
from .skill_match import _entry_matches, _skill_needles

if TYPE_CHECKING:
    from ..jd_match_analyzer import JDMatchResult


def _align_summary_from_skills(result: "JDMatchResult", language: str = "en") -> None:
    """Replace contradictory LLM summary/strengths with skill_details ground truth."""
    matched = [s for s in result.skill_details if s.status == "matched"]
    thin = [s for s in result.skill_details if s.status == "thin"]
    missing_c = [s for s in result.skill_details if s.status == "missing_critical"]
    missing_n = [s for s in result.skill_details if s.status == "missing_nice_to_have"]

    if matched:
        result.top_strengths = [s.skill_name for s in matched[:3]]

    def _names(items: list, limit: int = 8) -> str:
        return ", ".join(s.skill_name for s in items[:limit] if s.skill_name)

    parts: list[str] = []
    if language == "vi":
        if matched:
            parts.append(f"Có dẫn chứng cụ thể trên CV cho: {_names(matched)}.")
        if thin:
            parts.append(f"Chỉ xuất hiện mỏng (cần hỏi sâu): {_names(thin, 6)}.")
        if missing_c:
            parts.append(f"Thiếu bắt buộc so với JD: {_names(missing_c)}.")
        if missing_n:
            parts.append(f"Thiếu kỹ năng ưu tiên: {_names(missing_n, 6)}.")
        if not parts:
            parts.append("Chưa đủ dữ liệu skill để kết luận khớp JD.")
    else:
        if matched:
            parts.append(f"CV shows concrete evidence for: {_names(matched)}.")
        if thin:
            parts.append(f"Thin CV presence (probe in interview): {_names(thin, 6)}.")
        if missing_c:
            parts.append(f"Missing must-have vs JD: {_names(missing_c)}.")
        if missing_n:
            parts.append(f"Missing nice-to-have: {_names(missing_n, 6)}.")
        if not parts:
            parts.append("Insufficient skill evidence to conclude JD fit.")
    result.summary_verdict = " ".join(parts)


def _gap_names_in_text(text: str, skill_names: list[str]) -> list[str]:
    hit: list[str] = []
    lower = (text or "").lower()
    for name in skill_names:
        if _entry_matches(lower, _skill_needles(name)):
            hit.append(name)
    return hit


def _align_gap_narratives(result: "JDMatchResult", language: str = "en") -> None:
    """Make critical_gaps + probe current_state use missing vs thin consistently."""
    missing = [
        s for s in result.skill_details
        if (s.status or "").startswith("missing")
    ]
    thin = [s for s in result.skill_details if s.status == "thin"]
    missing_critical = [s for s in missing if s.status == "missing_critical"]
    missing_names = [s.skill_name for s in missing if s.skill_name]
    thin_names = [s.skill_name for s in thin if s.skill_name]

    deterministic: list[str] = []
    if missing_critical:
        names = ", ".join(s.skill_name for s in missing_critical[:6])
        if language == "vi":
            deterministic.append(
                f"Thiếu hoàn toàn trên CV: {names} (yêu cầu bắt buộc của JD)."
            )
        else:
            deterministic.append(
                f"Missing from CV entirely: {names} (core JD requirements)."
            )
    nice_missing = [s for s in missing if s.status == "missing_nice_to_have"]
    if nice_missing and not missing_critical:
        names = ", ".join(s.skill_name for s in nice_missing[:6])
        if language == "vi":
            deterministic.append(f"Thiếu hoàn toàn trên CV (ưu tiên): {names}.")
        else:
            deterministic.append(f"Missing from CV entirely (nice-to-have): {names}.")
    if thin:
        names = ", ".join(s.skill_name for s in thin[:6])
        if language == "vi":
            deterministic.append(
                f"Dẫn chứng mỏng trên CV (cần hỏi sâu): {names}."
            )
        else:
            deterministic.append(
                f"Thin CV evidence (probe for depth): {names}."
            )

    # Keep LLM gaps that do not restate the same skills with a conflicting frame.
    kept: list[str] = []
    for gap in result.critical_gaps or []:
        text = (gap or "").strip()
        if not text:
            continue
        named_missing = _gap_names_in_text(text, missing_names)
        named_thin = _gap_names_in_text(text, thin_names)
        if named_missing or named_thin:
            # Drop contradictory “no evidence / thin” framing for fully missing skills.
            if named_missing and (
                _ABSENCE_EVIDENCE.search(text)
                or re.search(r"(?i)\bthin\b|mỏng|không\s+rõ", text)
            ):
                continue
            # Prefer deterministic missing/thin lines for skills we already listed.
            if named_missing or named_thin:
                continue
        kept.append(text)

    result.critical_gaps = (deterministic + kept)[:5]

    # Probes: absence prose in current_state → explicit missing framing.
    for imp in result.improvements or []:
        cur = (imp.current_state or "").strip()
        named = _gap_names_in_text(cur, missing_names) if cur else []
        if not named and cur and _ABSENCE_EVIDENCE.search(cur):
            # current_state is generic absence — try title/description for skill names
            named = _gap_names_in_text(
                f"{imp.title} {imp.description}",
                missing_names,
            )
        if named:
            label = ", ".join(named)
            if language == "vi":
                imp.current_state = f"Thiếu hoàn toàn trên CV: {label}."
            else:
                imp.current_state = f"Missing from CV entirely: {label}."
        elif cur and _ABSENCE_EVIDENCE.search(cur):
            named_thin = _gap_names_in_text(cur, thin_names) or _gap_names_in_text(
                f"{imp.title} {imp.description}",
                thin_names,
            )
            if named_thin:
                continue  # keep thin probes with real quotes elsewhere
            if language == "vi":
                imp.current_state = "Thiếu hoàn toàn trên CV (không xuất hiện)."
            else:
                imp.current_state = "Missing from CV entirely (no mention)."
