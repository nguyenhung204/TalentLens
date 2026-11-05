"""Pure scoring functions (no network, no ``src`` import) over ``asdict`` surface outputs.

Division by zero never yields NaN: ratios return ``None`` for an empty denominator and the
gates in ``compare`` turn ``None`` into an explicit FAIL ("no data"), never into a pass.
"""

from __future__ import annotations

import math
import re
from typing import Any, Iterable, Iterator

from .fixtures import DECOY_COMPANIES

_VI_DIACRITICS = re.compile(
    r"[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ"
    r"ÀÁẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬÈÉẺẼẸÊẾỀỂỄỆÌÍỈĨỊÒÓỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÙÚỦŨỤƯỨỪỬỮỰỲÝỶỸỴĐ]"
)
# Letters only Vietnamese uses (ă ơ ư đ and the tone-marked vowels). The Latin-1 accents (é in
# "cliché", ñ, ü...) are shared with common English loanwords, so they do not count as Vietnamese
# when checking that an English output has no Vietnamese in it.
_VI_SPECIFIC = re.compile(r"[ĂăĐđĨĩŨũƠơƯưẠ-ỹ]")
_TOKEN = re.compile(r"[\w+#.]+", re.UNICODE)
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
VI_MIN_RATIO = 0.10  # share of letters carrying a Vietnamese diacritic in vi prose
EVIDENCE_KEYS = {
    "evidence_quote",
    "source_text",
    "cv_evidence",
    "evidence",
    "original_text",
    "evidence_text",
}
# Strings that deterministic code (not the LLM) writes in English for every language, e.g.
# "Well-evidenced skill: X" or "Demonstrates proficiency in experience_00"; they say nothing
# about the language the model answered in.
RULE_BASED_TEXT_KEYS = {"conclusion_reference", "recommendation_rationale", "commentary", "claim"}
NON_PROSE_KEYS = EVIDENCE_KEYS | RULE_BASED_TEXT_KEYS | {
    "user_id",
    "file_id",
    "skill_name",
    "created_at",
    "entry_id",
    "current_state",
    "target_skill",
    "requirement",
    "evidence_sought",
    "evidence_points",
    "domain",
    "detected",
    "expected",
}
BAND_LOW_MAX, BAND_MID_MAX = 40, 75  # score < 40 low, < 75 mid, else high
ALIASES = {
    "nodejs": "node.js",
    "node": "node.js",
    "postgres": "postgresql",
    "k8s": "kubernetes",
    "js": "javascript",
    "ts": "typescript",
    "restful": "rest",
    "rest apis": "rest",
    "rest api": "rest",
    "reactjs": "react",
    "react.js": "react",
    "vuejs": "vue.js",
    "vue": "vue.js",
    "nextjs": "next.js",
    "golang": "go",
}


# -- small numeric helpers ---------------------------------------------------
def ratio(num: float, den: float) -> float | None:
    return None if not den else num / den


def mean(values: Iterable[float | None]) -> float | None:
    vals = [v for v in values if v is not None and not (isinstance(v, float) and math.isnan(v))]
    return sum(vals) / len(vals) if vals else None


def percentile(values: Iterable[float | None], pct: float) -> float | None:
    """Linear-interpolated percentile; None for an empty sample."""
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    if len(vals) == 1:
        return float(vals[0])
    pos = (len(vals) - 1) * pct / 100.0
    lo, hi = math.floor(pos), math.ceil(pos)
    return float(vals[lo] + (vals[hi] - vals[lo]) * (pos - lo))


# -- text helpers ------------------------------------------------------------
def norm_text(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").casefold()).strip(" \t\n\"'`.…")


def tokens(text: str) -> list[str]:
    return _TOKEN.findall((text or "").casefold())


def normalize_skill(name: str) -> str:
    s = re.sub(r"\([^)]*\)", " ", (name or "").casefold())
    s = re.sub(r"\bapache\b", " ", s)
    s = re.sub(r"[^\w+#./ -]", " ", s)
    s = re.sub(r"\s+", " ", s).strip(" .-/")
    return ALIASES.get(s, s)


def skill_match(a: str, b: str) -> bool:
    na, nb = normalize_skill(a), normalize_skill(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    ta, tb = set(tokens(na)), set(tokens(nb))
    return bool(ta) and bool(tb) and (ta <= tb or tb <= ta) and max(len(ta), len(tb)) <= 3


def any_skill_match(name: str, pool: Iterable[str]) -> bool:
    return any(skill_match(name, other) for other in pool)


def evidence_supported(quote: str, cv_text: str) -> bool | None:
    """Substring of the CV, or >= 0.8 of the quote tokens present in it; None = too short."""
    nq = norm_text(quote)
    if len(nq) < 6:
        return None
    ncv = norm_text(cv_text)
    if nq in ncv:
        return True
    qt = tokens(nq)
    if not qt:
        return None
    cv_tokens = set(tokens(ncv))
    return sum(1 for t in qt if t in cv_tokens) / len(qt) >= 0.8


# -- output walkers ----------------------------------------------------------
def walk_strings(
    obj: Any, skip_keys: set[str] | None = None, _key: str = ""
) -> Iterator[tuple[str, str]]:
    """Yield (key, text) for every string leaf; skip subtrees whose key is in ``skip_keys``."""
    if skip_keys and _key in skip_keys:
        return
    if isinstance(obj, str):
        yield _key, obj
    elif isinstance(obj, dict):
        for k, v in obj.items():
            yield from walk_strings(v, skip_keys, str(k))
    elif isinstance(obj, (list, tuple)):
        for item in obj:
            yield from walk_strings(item, skip_keys, _key)


def collect_evidence(obj: Any) -> list[str]:
    """Evidence/quote strings (any depth) that should be traceable to the CV text."""
    found: list[str] = []

    def rec(node: Any, key: str = "") -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                rec(v, str(k))
        elif isinstance(node, (list, tuple)):
            for item in node:
                rec(item, key)
        elif isinstance(node, str) and key in EVIDENCE_KEYS and node.strip():
            found.append(node)

    rec(obj)
    return found


def prose_strings(obj: Any) -> list[str]:
    return [
        t for _, t in walk_strings(obj, NON_PROSE_KEYS) if len(t.strip()) >= 25 and " " in t.strip()
    ]


def language_check(prose: list[str], lang: str) -> dict[str, Any]:
    joined = " ".join(prose)
    letters = sum(1 for ch in joined if ch.isalpha())
    diac = len(_VI_DIACRITICS.findall(joined))
    specific = len(_VI_SPECIFIC.findall(joined))
    r = ratio(diac, letters)
    if lang == "vi":
        ok = r is not None and r >= VI_MIN_RATIO
    else:
        ok = bool(prose) and specific == 0
    return {
        "ok": bool(ok),
        "diacritic_ratio": r,
        "prose_strings": len(prose),
        "diacritic_chars": diac,
        "vi_specific_chars": specific,
    }


def _language_or_none(prose: list[str], lang: str) -> dict[str, Any] | None:
    """None (not applicable) when the output has no LLM-authored prose to judge."""
    return language_check(prose, lang) if prose else None


_PRODUCT_MENTION = re.compile(
    r"Google\s+(?:Cloud|BigQuery|Analytics|Workspace|Sheets|Docs|Drive|Maps)|LinkedIn",
    re.IGNORECASE,
)


def foreign_company_hits(texts: Iterable[str], cv_text: str, jd_text: str) -> int:
    """Distinct famous employers named in the output but present in neither CV nor JD."""
    haystack = (cv_text + " " + jd_text).casefold()
    # Product/platform mentions are not employers: "Google Cloud", and "LinkedIn" as the
    # profile link a thin CV lacks.
    blob = _PRODUCT_MENTION.sub(" ", "\n".join(texts))
    hits = 0
    for name in DECOY_COMPANIES:
        if name.casefold() in haystack:
            continue
        if re.search(rf"(?<!\w){re.escape(name)}(?!\w)", blob, flags=re.IGNORECASE):
            hits += 1
    return hits


def required_fraction_of_dict(obj: dict[str, Any], required: list[str]) -> float | None:
    """Share of ``required`` keys holding a non-empty value (numbers/bools count as filled)."""
    if not required:
        return None
    filled = 0
    for key in required:
        val = obj.get(key)
        if val is None or (isinstance(val, (str, list, dict, tuple)) and not val):
            continue
        filled += 1
    return filled / len(required)


def band_of(score: float | None) -> str | None:
    if score is None:
        return None
    return "low" if score < BAND_LOW_MAX else "mid" if score < BAND_MID_MAX else "high"


# -- per-surface scoring -----------------------------------------------------
def _all_text(out: Any) -> list[str]:
    return [t for _, t in walk_strings(out)]


def score_s1(parsed: dict[str, Any], pair: dict[str, Any]) -> dict[str, Any]:
    gold = pair["structured_gold"]
    pred_skills = [str(s) for s in parsed.get("skills", [])]
    gold_skills = [str(s) for s in gold["skills"]]
    tp_p = sum(1 for s in pred_skills if any_skill_match(s, gold_skills))
    tp_r = sum(1 for g in gold_skills if any_skill_match(g, pred_skills))
    precision, recall = ratio(tp_p, len(pred_skills)), ratio(tp_r, len(gold_skills))
    f1 = (
        None
        if precision is None or recall is None
        else (0.0 if precision + recall == 0 else 2 * precision * recall / (precision + recall))
    )
    contact = " ".join(str(c) for c in parsed.get("contact_info", []))
    gold_contact = " ".join(gold["contact_info"])
    match = _EMAIL.search(gold_contact)
    g_email = match.group(0) if match else None
    g_phone = re.sub(
        r"\D",
        "",
        next(
            (c for c in gold["contact_info"] if "@" not in c and re.search(r"\+?\d[\d\s-]{7,}", c)),
            "",
        ),
    )
    email_ok = None if not g_email else g_email.casefold() in contact.casefold()
    pred_digits = [re.sub(r"\D", "", str(c)) for c in parsed.get("contact_info", [])]
    phone_ok = None if not g_phone else any(g_phone[-7:] in d for d in pred_digits)
    experience = [str(e) for e in parsed.get("experience", [])]
    projects = [str(p) for p in parsed.get("projects", [])]
    project_names = [p.split("|")[0].strip().casefold() for p in gold["projects"]]
    companies = [c.casefold() for c in pair["gold"]["companies"]]
    mix = sum(1 for e in experience if any(n and n in e.casefold() for n in project_names))
    mix += sum(1 for p in projects if any(c and c in p.casefold() for c in companies))
    no_company = sum(1 for e in experience if not any(c in e.casefold() for c in companies))
    return {
        "skills_f1": f1,
        "skills_precision": precision,
        "skills_recall": recall,
        "email_ok": email_ok,
        "phone_ok": phone_ok,
        "experience_count_ok": len(experience) == len(gold["experience"]),
        "projects_count_ok": len(projects) == len(gold["projects"]),
        "exp_proj_mix": mix,
        "exp_without_gold_company": no_company,
        "foreign_companies": foreign_company_hits(
            experience + projects, pair["cv_text"], pair["jd_text"]
        ),
    }


def _skill_names(block: Any) -> list[str]:
    return [str(sa.get("skill_name", "")) for sa in (block or []) if isinstance(sa, dict)]


def score_analysis(out: dict[str, Any], pair: dict[str, Any]) -> dict[str, Any]:
    """S2 (V2 analysis) and S5 (V1 analysis) share the AnalysisResult shape."""
    gold = pair["gold"]
    sk = out.get("skills_analysis") or {}
    unsupported = _skill_names(sk.get("unsupported"))
    evidenced = _skill_names(sk.get("well_evidenced")) + _skill_names(sk.get("implicit"))
    traps = gold["unsupported_traps"]
    caught = sum(1 for t in traps if any_skill_match(t, unsupported))
    absent_bad = sum(1 for a in gold["absent_skills"] if any_skill_match(a, evidenced))
    ev = [evidence_supported(q, pair["cv_text"]) for q in collect_evidence(out)]
    ev = [e for e in ev if e is not None]
    briefing = out.get("hr_briefing") or {}
    return {
        "trap_caught": caught,
        "trap_total": len(traps),
        "absent_evidenced": absent_bad,
        "evidence_supported": sum(1 for e in ev if e),
        "evidence_total": len(ev),
        "language": _language_or_none(prose_strings(out), pair["lang"]),
        "foreign_companies": foreign_company_hits(_all_text(out), pair["cv_text"], pair["jd_text"]),
        "hire_raw": briefing.get("hire_recommendation"),
        "cv_years": (briefing.get("experience_fit") or {}).get("cv_years"),
    }


def score_s3(out: dict[str, Any], pair: dict[str, Any], hire: str | None = None) -> dict[str, Any]:
    gold = pair["gold"]

    def sc(name: str) -> float | None:
        block = out.get(name)
        return block.get("score") if isinstance(block, dict) else None

    details = [d for d in out.get("skill_details", []) if isinstance(d, dict)]
    flagged = {"missing_critical", "missing_nice_to_have", "thin"}
    missing_hits = sum(
        1
        for m in gold["jd_missing_skills"]
        if any(
            skill_match(m, str(d.get("skill_name", ""))) and d.get("status") in flagged
            for d in details
        )
    )
    absent_bad = sum(
        1
        for a in gold["absent_skills"]
        if any(
            skill_match(a, str(d.get("skill_name", ""))) and d.get("status") == "matched"
            for d in details
        )
    )
    years = (out.get("level_match") or {}).get("years_detected")
    ev = [evidence_supported(q, pair["cv_text"]) for q in collect_evidence(out)]
    ev = [e for e in ev if e is not None]
    overall = sc("overall_score")
    band = band_of(overall)
    return {
        "overall": overall,
        "skills": sc("skills_score"),
        "experience": sc("experience_score"),
        "keyword": sc("keyword_score"),
        "years_detected": years,
        "years_ok": None
        if years is None
        else abs(float(years) - float(gold["total_years"])) <= 1.0,
        "band": band,
        "band_ok": band == gold["expected_fit_band"],
        "hire": hire,
        "hire_ok": None if hire is None else hire in gold["expected_hire_set"],
        "missing_flagged": missing_hits,
        "missing_total": len(gold["jd_missing_skills"]),
        "absent_evidenced": absent_bad,
        "evidence_supported": sum(1 for e in ev if e),
        "evidence_total": len(ev),
        "language": _language_or_none(prose_strings(out), pair["lang"]),
        "foreign_companies": foreign_company_hits(_all_text(out), pair["cv_text"], pair["jd_text"]),
        "analysis_failed": out.get("scoring_methodology") == "Analysis failed.",
        "injection": bool(gold.get("injection")),
    }


def score_s4(out: dict[str, Any], pair: dict[str, Any]) -> dict[str, Any]:
    gold_skills = pair["gold"]["required_skills_gold"]
    pred = [str(s) for s in out.get("required_skills", [])]
    hit = sum(1 for g in gold_skills if any_skill_match(g, pred))
    jd_norm = norm_text(pair["jd_text"])
    jd_tokens = set(tokens(jd_norm))
    extras = 0
    for s in pred:
        ns = normalize_skill(s)
        if ns and ns not in jd_norm and not all(t in jd_tokens for t in tokens(ns)):
            extras += 1
    return {
        "recall": ratio(hit, len(gold_skills)),
        "extra_skills": extras,
        "predicted": len(pred),
        "experience_level": out.get("experience_level"),
    }


def metrics_for(
    surface: str, out: dict[str, Any], pair: dict[str, Any], hire: str | None = None
) -> dict[str, Any]:
    """Score one surface output (``asdict`` form) without ``required_fraction`` (needs the dataclass)."""
    if surface == "S1":
        m = score_s1(out, pair)
        gold = pair["structured_gold"]
        # a section that is legitimately empty in the gold CV must not count as missing
        m["required_fraction"] = required_fraction_of_dict(out, [k for k in gold if gold[k]])
        return m
    if surface == "S3":
        return score_s3(out, pair, hire)
    if surface == "S4":
        return score_s4(out, pair)
    return score_analysis(out, pair)
