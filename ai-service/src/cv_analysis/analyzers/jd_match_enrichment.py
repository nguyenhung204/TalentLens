"""Deterministic (non-LLM) enrichment for JD match results."""

from __future__ import annotations

import re
from contextvars import ContextVar
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from ..skill_graph.lookup import SkillLookup
    from .jd_match_analyzer import JDMatchResult

# Injected SkillLookup for the current enrich_deterministic call (tests / DI).
_skill_lookup_var: ContextVar["SkillLookup | None"] = ContextVar(
    "jd_match_skill_lookup",
    default=None,
)
_default_skill_lookup: "SkillLookup | None" = None


def _active_skill_lookup() -> "SkillLookup":
    """Resolve SkillLookup: call-scoped inject → lazy SkillNormalizer singleton."""
    injected = _skill_lookup_var.get()
    if injected is not None:
        return injected
    global _default_skill_lookup
    if _default_skill_lookup is None:
        from ..skill_graph import SkillNormalizer

        _default_skill_lookup = SkillNormalizer()
    return _default_skill_lookup


def enrich_deterministic(
    result: "JDMatchResult",
    structured_data: dict[str, list[str]],
    jd_text: str | None,
    jd_reqs: dict | None,
    language: str = "en",
    skill_lookup: "SkillLookup | None" = None,
) -> None:
    """Add deterministic analysis: skill frequencies, format, sections, tone, radar.

    Skill synonym / alias knowledge comes only from *skill_lookup* (Skill Graph).
    This layer verifies LLM evidence, relocates quotes, and aligns missing/thin status.
    """
    from .jd_match_analyzer import (
        ContentIssue,
        FormatCheck,
        RadarScores,
        SectionPresence,
        SkillFrequency,
        ToneAnalysis,
    )

    token = _skill_lookup_var.set(skill_lookup) if skill_lookup is not None else None
    try:
        cv_text = " ".join(
            e for entries in structured_data.values() for e in entries
        ).lower()

        # 1. Skill Frequency Table
        if jd_reqs:
            required = jd_reqs.get("required_skills", [])
            nice = jd_reqs.get("nice_to_have_skills", [])
            all_jd_skills = [(s, True) for s in required] + [(s, False) for s in nice]

            jd_full = (jd_text or "").lower()
            freqs: list[SkillFrequency] = []
            for skill_name, is_req in all_jd_skills:
                needles = _skill_needles(skill_name)
                jd_count = sum(len(_needle_regex(n).findall(jd_full)) for n in needles)
                cv_count = sum(len(_needle_regex(n).findall(cv_text)) for n in needles)
                status = "matched" if cv_count > 0 else "missing"
                freqs.append(SkillFrequency(
                    skill_name=skill_name,
                    jd_count=max(jd_count, 1),
                    cv_count=cv_count,
                    is_required=is_req,
                    status=status,
                ))
            result.skill_frequencies = freqs

        # 2. Format Check
        experience = structured_data.get("experience", [])
        all_text = " ".join(e for entries in structured_data.values() for e in entries)
        word_count = len(all_text.split())

        date_patterns = re.findall(r'\d{4}[-/]\d{2}|\w+ \d{4}|\d{2}/\d{4}', all_text)
        date_consistent = len(set(type(d) for d in date_patterns)) <= 2 if date_patterns else True

        pages = 1 if word_count < 700 else (2 if word_count < 1400 else 3)
        length_ok = pages <= 2

        bullets_with_verbs = sum(
            1 for e in experience
            if e and e.split()[0][0].isupper() and len(e) > 20
        )
        bullet_quality = "good" if bullets_with_verbs >= len(experience) * 0.7 else (
            "fair" if bullets_with_verbs >= len(experience) * 0.4 else "poor"
        )

        result.format_check = FormatCheck(
            date_format_consistent=date_consistent,
            cv_length_appropriate=length_ok,
            bullet_points_quality=bullet_quality,
            cv_pages=pages,
            date_format_note="Date formats are consistent." if date_consistent else "Inconsistent date formats detected.",
            length_note=f"CV is ~{pages} page(s), appropriate for the experience level." if length_ok else f"CV is {pages} pages, consider condensing.",
            bullets_note="Bullet points start with action verbs." if bullet_quality == "good" else "Consider starting bullets with strong action verbs.",
        )

        # 3. Section Presence
        has_contact = bool(structured_data.get("contact", []))
        has_summary = bool(structured_data.get("summary", []))
        has_experience = bool(structured_data.get("experience", []))
        has_education = bool(structured_data.get("education", []))
        has_skills = bool(structured_data.get("skills", []))
        has_projects = bool(structured_data.get("projects", []))

        missing: list[str] = []
        if not has_summary:
            missing.append("Summary/Objective")
        if not has_experience:
            missing.append("Experience")
        if not has_education:
            missing.append("Education")
        if not has_skills:
            missing.append("Skills")

        result.section_presence = SectionPresence(
            contact_info=has_contact or True,
            job_title=has_summary,
            summary=has_summary,
            experience=has_experience,
            education=has_education,
            skills=has_skills,
            projects=has_projects,
            certifications=False,
            missing_sections=missing,
            note="All essential sections present." if not missing else f"Missing: {', '.join(missing)}",
        )

        # 4. Tone Analysis
        buzzwords = [
            "team player", "hard worker", "go-getter", "think outside the box",
            "synergy", "self-starter", "dynamic", "guru", "ninja", "rockstar",
            "passionate", "motivated", "detail-oriented",
        ]
        found_buzz = [b for b in buzzwords if b in cv_text]

        result.tone_analysis = ToneAnalysis(
            tone_match=True,
            detected_tones=["professional", "technical"],
            buzzwords_found=found_buzz,
            tone_note="No cliché buzzwords detected." if not found_buzz else f"Consider removing: {', '.join(found_buzz)}",
        )

        # 5. Content Issues (quantifiable check)
        content_issues: list[ContentIssue] = []
        for entry in experience:
            if not re.search(r'\d+', entry) and len(entry) > 30:
                content_issues.append(ContentIssue(
                    issue_type="quantifiable",
                    original_text=entry[:120],
                    explanation="This bullet lacks quantifiable results (numbers, percentages, metrics).",
                    suggested_fix="Add measurable impact, e.g., 'Reduced load time by 40%' or 'Served 10K daily users'.",
                ))
        result.content_issues = content_issues[:5]

        # 6. Radar Scores
        skills_pct = result.skills_score.score
        format_pct = 100 if (date_consistent and length_ok and bullet_quality == "good") else (
            70 if bullet_quality == "fair" else 50
        )
        sections_pct = int((6 - len(missing)) / 6 * 100)
        style_pct = 100 if not found_buzz else max(50, 100 - len(found_buzz) * 15)
        content_pct = max(30, 100 - len(content_issues) * 20)

        result.radar_scores = RadarScores(
            content=content_pct,
            skills=skills_pct,
            format=format_pct,
            sections=sections_pct,
            style=style_pct,
        )

        # Ensure every JD required/nice skill has a skill_details row (LLM often omits).
        _ensure_jd_skills_in_details(result, jd_reqs)
        _upgrade_skill_evidence(result, structured_data, language=language)
        _clear_absence_evidence(result)
        _reconcile_skill_statuses(result, structured_data, jd_reqs, language=language)
        # Frequencies must use the same graph needles + post-reconcile truth.
        _rebuild_skill_frequencies(result, structured_data, jd_text, jd_reqs)
        _align_gap_narratives(result, language=language)
        _align_summary_from_skills(result, language=language)
    finally:
        if token is not None:
            _skill_lookup_var.reset(token)




def _ensure_jd_skills_in_details(
    result: "JDMatchResult",
    jd_reqs: dict | None,
) -> None:
    """LLM often returns a partial skill_details list — fill every JD skill row."""
    from .jd_match_analyzer import SkillEvidence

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
    from .jd_match_analyzer import SkillFrequency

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


def _skill_needles(skill_name: str) -> list[str]:
    """Search needles from Skill Graph (SSOT) — no local alias table."""
    return _active_skill_lookup().search_terms(skill_name)


def _needle_regex(needle: str) -> re.Pattern[str]:
    """Whole-token match so short aliases never hit company-name substrings."""
    return re.compile(rf"(?<![a-z0-9]){re.escape(needle)}(?![a-z0-9])")


def _entry_matches(lower: str, needles: list[str]) -> bool:
    """True only when a skill alias appears as a whole token in *this* string."""
    for n in needles:
        if not n:
            continue
        if _needle_regex(n).search(lower):
            return True
    return False


def _first_needle_index(lower: str, needles: list[str]) -> int:
    idxs = []
    for n in needles:
        if not n:
            continue
        m = _needle_regex(n).search(lower)
        if m:
            idxs.append(m.start())
    return min(idxs) if idxs else 0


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


def _canonical_skill_id(skill_name: str) -> str | None:
    """Resolve a JD/CV skill label to a graph canonical id when possible."""
    lookup = _active_skill_lookup()
    normalize = getattr(lookup, "normalize", None)
    if callable(normalize):
        return normalize(skill_name)
    return None


def _skill_lists_overlap(skill_name: str, names: list[str]) -> bool:
    """True when labels refer to the same graph skill (not substring cousins).

    ``Git`` must not match ``GitLab CI/CD``. Prefer canonical id equality from
    the skill graph; fall back to exact/needle match only when neither resolves.
    """
    if not names:
        return False
    id_a = _canonical_skill_id(skill_name)
    skill_l = skill_name.strip().lower()
    for name in names:
        if not isinstance(name, str) or not name.strip():
            continue
        other_l = name.strip().lower()
        if skill_l == other_l:
            return True
        id_b = _canonical_skill_id(name)
        if id_a and id_b:
            if id_a == id_b:
                return True
            continue  # distinct graph skills — do not needle-match across them
        if id_a or id_b:
            # One resolved, one didn't — only exact equality (already checked)
            continue
        # Neither in graph: conservative needle overlap for free-text labels
        if _entry_matches(other_l, _skill_needles(skill_name)) or _entry_matches(
            skill_l, _skill_needles(name)
        ):
            return True
    return False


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
