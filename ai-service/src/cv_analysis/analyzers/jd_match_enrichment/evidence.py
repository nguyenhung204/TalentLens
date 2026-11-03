"""Skill-evidence normalization: weak/absence detection, quote grounding and upgrade."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

from .skill_match import _entry_matches, _first_needle_index, _skill_needles

if TYPE_CHECKING:
    from ..jd_match_analyzer import JDMatchResult

# Meta phrasings that describe *where* a skill was found instead of quoting CV text.
_WEAK_EVIDENCE = re.compile(
    r"(?ix)"
    r"("
    r"listed\s+(?:in|under|as)\b"
    r"|skills?\s+list\s+includes?"
    r"|skills?\s+(?:list|section)\b"
    r"|in\s+skills\s+and\s+experience"
    r"|mentioned\s+in\s+(?:the\s+)?(?:skills|experience|projects|cv|resume|summary)\b"
    r"|experience\s+entry\b"
    r"|\bmentions?\b"
    r"|appears?\s+in\s+(?:the\s+)?(?:skills|experience|projects|cv|resume|summary)\b"
    r"|found\s+(?:in|under)\s+(?:the\s+)?(?:skills|experience|projects|cv|resume)\b"
    r"|present\s+in\s+(?:the\s+)?(?:skills|experience|projects|cv|resume)\b"
    r"|included\s+in\s+(?:the\s+)?(?:skills|experience)\b"
    r")"
)


def _normalize_quote_fragment(text: str) -> str:
    return re.sub(r"^[\s.…]+|[\s.…]+$", "", (text or "").strip()).lower()


def _quote_grounded_in_cv(
    evidence: str,
    skill_name: str,
    structured_data: dict[str, list[str]],
) -> bool:
    """Evidence must contain the skill and overlap a real CV bullet that also has it."""
    needles = _skill_needles(skill_name)
    ev = (evidence or "").strip()
    if not ev:
        return False
    ev_l = ev.lower()
    if not _entry_matches(ev_l, needles):
        return False

    frag = _normalize_quote_fragment(ev)
    if len(frag) < 8:
        min_overlap = len(frag)
    else:
        min_overlap = min(48, len(frag))

    for entries in structured_data.values():
        for entry in entries or []:
            if not isinstance(entry, str) or not entry.strip():
                continue
            el = entry.strip().lower()
            if not _entry_matches(el, needles):
                continue
            # Evidence is a clip/substring of a real bullet — always OK.
            if frag in el:
                return True
            # Bullet embedded in evidence: only if the bullet is substantial, or
            # evidence is essentially the short skills chip (not long meta prose).
            if el in frag:
                if len(el) >= 40 or len(frag) <= len(el) + 12:
                    return True
                continue
            if len(frag) >= min_overlap:
                for i in range(0, len(frag) - min_overlap + 1):
                    if frag[i : i + min_overlap] in el:
                        return True
    return False


def _clip_quote(quote: str, needles: list[str]) -> str:
    quote = quote.strip()
    if len(quote) <= 280:
        return quote
    lower = quote.lower()
    idx = _first_needle_index(lower, needles)
    start = max(0, idx - 60)
    end = min(len(quote), idx + 200)
    snippet = quote[start:end].strip()
    if start > 0:
        snippet = "…" + snippet
    if end < len(quote):
        snippet = snippet + "…"
    return snippet


def _quote_specificity(entry: str, section: str) -> int:
    """Higher = better evidence. Prefer long experience/project bullets over skill chips."""
    text = entry.strip()
    length = len(text)
    if section == "skills":
        # Skills chips / comma lists are last resort.
        return min(length, 48)
    # Prefer concrete bullets (length + slight bonus for digits / action tone).
    score = length
    if re.search(r"\d", text):
        score += 40
    if text[:1].isupper() and length > 40:
        score += 20
    return score


def _find_best_quote(
    skill_name: str,
    structured_data: dict[str, list[str]],
) -> tuple[str, str] | None:
    """Return (quote, source_section) preferring experience/projects over skills.

    A bullet is eligible only when the skill (or an alias) appears in that same
    string — never score a long role bullet that merely coexists with the skill
    elsewhere on the CV.
    """
    needles = _skill_needles(skill_name)
    section_order = ("experience", "projects", "summary", "education", "skills")

    for section in section_order:
        entries = structured_data.get(section) or []
        best: tuple[str, int] | None = None
        for entry in entries:
            if not isinstance(entry, str) or not entry.strip():
                continue
            lower = entry.lower()
            if not _entry_matches(lower, needles):
                continue
            score = _quote_specificity(entry, section)
            if best is None or score > best[1]:
                best = (entry, score)
        if best is not None:
            return _clip_quote(best[0], needles), section
    return None


def _is_weak_evidence(evidence: str, skill_name: str) -> bool:
    """True when evidence is empty, just the skill chip, or meta location prose."""
    text = (evidence or "").strip()
    if not text:
        return True
    if _WEAK_EVIDENCE.search(text) is not None:
        return True

    # Skill name must appear in the evidence string itself (no cross-attribution).
    if not _entry_matches(text.lower(), _skill_needles(skill_name)):
        return True

    sn = skill_name.strip()
    sn_l = sn.lower()
    stripped = text.strip("\"'`")
    if stripped.lower() == sn_l:
        return True
    if text.lower() in {sn_l, f'"{sn_l}"', f"'{sn_l}'", f"`{sn_l}`"}:
        return True

    # Short "Skill …" lines that are mostly location filler, not a CV sentence.
    if sn_l in text.lower() and len(text) < len(sn) + 48:
        remainder = re.sub(re.escape(sn), "", text, count=1, flags=re.I)
        remainder = re.sub(r"[\"'`()[\];,:.-]+", " ", remainder).strip().lower()
        if not remainder:
            return True
        meta_tokens = {
            "in", "skills", "list", "listed", "under", "section", "and",
            "experience", "projects", "cv", "resume", "includes", "include",
            "mentioned", "mentions", "mention", "entry", "the", "a", "an",
            "found", "appears", "present", "from", "of", "with",
        }
        tokens = [t for t in remainder.split() if t]
        if tokens and all(t in meta_tokens or t.startswith("(") for t in tokens):
            return True

    return False


_ABSENCE_EVIDENCE = re.compile(
    r"(?ix)"
    r"("
    r"not\s+found"
    r"|no\s+matching\s+evidence"
    r"|no\s+evidence"
    r"|absent\s+from"
    r"|missing\s+from\s+(?:the\s+)?(?:cv|resume)"
    r"|not\s+(?:present|mentioned|listed)\s+on"
    r"|không\s+tìm"
    r"|không\s+có\s+dẫn"
    r"|chưa\s+(?:thấy|có)"
    r"|không\s+xuất\s+hiện"
    r")"
)


def _clear_absence_evidence(result: "JDMatchResult") -> None:
    """Drop non-quote absence prose from evidence so UI won't offer Show on CV."""
    for skill in result.skill_details:
        evidence = (skill.evidence or "").strip()
        if not evidence or not _ABSENCE_EVIDENCE.search(evidence):
            continue
        skill.evidence = ""
        if skill.status.startswith("missing") or skill.status == "thin":
            skill.source_section = ""


def _upgrade_skill_evidence(
    result: "JDMatchResult",
    structured_data: dict[str, list[str]],
    language: str = "en",
) -> None:
    for skill in result.skill_details:
        if skill.status != "matched":
            continue
        evidence = (skill.evidence or "").strip()
        weak = _is_weak_evidence(evidence, skill.skill_name)
        grounded = _quote_grounded_in_cv(evidence, skill.skill_name, structured_data)
        # Keep only grounded experience/project quotes; otherwise lift to a real bullet.
        if (
            not weak
            and grounded
            and skill.source_section
            and skill.source_section != "skills"
        ):
            continue

        found = _find_best_quote(skill.skill_name, structured_data)
        if not found:
            # Hallucinated company attribution with no real CV quote for this skill.
            if (weak or not grounded) and evidence:
                skill.evidence = ""
                skill.source_section = "skills"
            continue
        quote, section = found
        # Skills chips alone are still weak; prefer them over meta location prose
        # only when no experience/project/summary sentence exists.
        if section == "skills" and _is_weak_evidence(quote, skill.skill_name):
            if weak or not grounded:
                skill.evidence = quote.strip() or skill.skill_name
                skill.source_section = section
            continue

        skill.evidence = quote
        skill.source_section = section
        if not (skill.reasoning or "").strip():
            if language == "vi":
                skill.reasoning = (
                    f"Xuất hiện trong phần {section} của CV với ngữ cảnh cụ thể "
                    f"so với yêu cầu JD."
                )
            else:
                skill.reasoning = (
                    f"Appears in CV {section} with concrete context for this JD requirement."
                )
