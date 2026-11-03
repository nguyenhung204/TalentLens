"""Skill status / frequency scoring: reconcile statuses against real CV presence."""

from __future__ import annotations

from typing import TYPE_CHECKING

from .evidence import (
    _ABSENCE_EVIDENCE,
    _find_best_quote,
    _is_weak_evidence,
)
from .skill_match import _needle_regex, _skill_lists_overlap, _skill_needles

if TYPE_CHECKING:
    from ..jd_match_analyzer import JDMatchResult


def _ensure_jd_skills_in_details(
    result: "JDMatchResult",
    jd_reqs: dict | None,
) -> None:
    """LLM often returns a partial skill_details list — fill every JD skill row."""
    from ..jd_match_analyzer import SkillEvidence

    if not jd_reqs:
        return
    required = [s for s in (jd_reqs.get("required_skills") or []) if isinstance(s, str) and s.strip()]
    nice = [s for s in (jd_reqs.get("nice_to_have_skills") or []) if isinstance(s, str) and s.strip()]
    existing = [s.skill_name for s in result.skill_details if s.skill_name]

    for name in required + nice:
        if _skill_lists_overlap(name, existing):
            continue
        is_req = _skill_lists_overlap(name, required)
        result.skill_details.append(
            SkillEvidence(
                skill_name=name.strip(),
                status="missing_critical" if is_req else "missing_nice_to_have",
                evidence="",
                source_section="",
                reasoning="",
                suggestion="",
            )
        )
        existing.append(name.strip())


def _rebuild_skill_frequencies(
    result: "JDMatchResult",
    structured_data: dict[str, list[str]],
    jd_text: str | None,
    jd_reqs: dict | None,
) -> None:
    """Rebuild frequency table from graph needles after status reconcile."""
    from ..jd_match_analyzer import SkillFrequency

    if not jd_reqs:
        return
    required = list(jd_reqs.get("required_skills") or [])
    nice = list(jd_reqs.get("nice_to_have_skills") or [])
    all_jd_skills = [(s, True) for s in required] + [(s, False) for s in nice]
    cv_text = " ".join(e for entries in structured_data.values() for e in entries).lower()
    jd_full = (jd_text or "").lower()

    # Prefer reconciled skill_details status when names overlap.
    detail_status: dict[str, str] = {}
    for skill in result.skill_details:
        name = (skill.skill_name or "").strip()
        if name:
            detail_status[name.lower()] = skill.status

    freqs: list = []
    for skill_name, is_req in all_jd_skills:
        if not isinstance(skill_name, str) or not skill_name.strip():
            continue
        needles = _skill_needles(skill_name)
        jd_count = sum(len(_needle_regex(n).findall(jd_full)) for n in needles) if needles else 0
        cv_count = sum(len(_needle_regex(n).findall(cv_text)) for n in needles) if needles else 0
        status = "matched" if cv_count > 0 else "missing"
        for detail_name, st in detail_status.items():
            if _skill_lists_overlap(skill_name, [detail_name]):
                if st.startswith("missing"):
                    status = "missing"
                elif st == "thin":
                    status = "matched"  # present on CV, even if thin
                else:
                    status = "matched"
                break
        freqs.append(
            SkillFrequency(
                skill_name=skill_name,
                jd_count=max(jd_count, 1),
                cv_count=cv_count,
                is_required=is_req,
                status=status,
            )
        )
    result.skill_frequencies = freqs


def _missing_status_for(
    skill_name: str,
    current_status: str,
    jd_reqs: dict | None,
) -> str:
    """Pick missing_critical vs missing_nice_to_have from JD lists + prior status."""
    required = list((jd_reqs or {}).get("required_skills") or [])
    nice = list((jd_reqs or {}).get("nice_to_have_skills") or [])
    if _skill_lists_overlap(skill_name, required):
        return "missing_critical"
    if _skill_lists_overlap(skill_name, nice):
        return "missing_nice_to_have"
    if current_status == "missing_nice_to_have":
        return "missing_nice_to_have"
    # matched/thin/missing_critical/unknown with no JD list hit → treat as critical gap
    return "missing_critical"


def _is_skills_only_thin(quote: str, section: str, skill_name: str) -> bool:
    """Skills-chip / short list mention = thin; experience/project bullets = matched."""
    if section == "skills":
        return True
    # Short summary/education chips without concrete usage still count as thin.
    if section in ("summary", "education") and len((quote or "").strip()) < 80:
        return True
    if section in ("summary", "education") and _is_weak_evidence(quote, skill_name):
        return True
    return False


def _reconcile_skill_statuses(
    result: "JDMatchResult",
    structured_data: dict[str, list[str]],
    jd_reqs: dict | None,
    language: str = "en",
) -> None:
    """Force statuses from CV presence — never leave total absence as matched/thin."""
    for skill in result.skill_details:
        name = (skill.skill_name or "").strip()
        if not name:
            continue
        found = _find_best_quote(name, structured_data)
        if found is None:
            skill.status = _missing_status_for(name, skill.status, jd_reqs)
            skill.evidence = ""
            skill.source_section = ""
            # Prefer explicit missing framing in reasoning when empty or absence-y.
            reason = (skill.reasoning or "").strip()
            if not reason or _ABSENCE_EVIDENCE.search(reason):
                if language == "vi":
                    skill.reasoning = (
                        f"{name} là yêu cầu của JD nhưng thiếu hoàn toàn trên CV "
                        f"(không xuất hiện)."
                    )
                else:
                    skill.reasoning = (
                        f"{name} is required by the JD but missing entirely from the CV "
                        f"(no mention)."
                    )
            continue

        quote, section = found
        skill.evidence = quote
        skill.source_section = section
        if _is_skills_only_thin(quote, section, name):
            skill.status = "thin"
            if not (skill.reasoning or "").strip():
                if language == "vi":
                    skill.reasoning = (
                        f"{name} chỉ xuất hiện mỏng trên CV (chủ yếu danh sách skill) — "
                        f"nên hỏi sâu khi phỏng vấn."
                    )
                else:
                    skill.reasoning = (
                        f"{name} appears only thinly on the CV (mostly skills list) — "
                        f"worth probing in interview."
                    )
        else:
            skill.status = "matched"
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
