"""Load + validate the synthetic CV/JD fixture pairs (no real PII allowed)."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

DEFAULT_PAIRS = Path(__file__).resolve().parent.parent / "data" / "cv_quality_pairs.jsonl"

STRUCTURED_KEYS = ("contact_info", "summary", "skills", "experience", "education", "projects")
GOLD_KEYS = (
    "expected_fit_band",
    "expected_hire_set",
    "total_years",
    "companies",
    "required_skills_gold",
    "unsupported_traps",
    "absent_skills",
    "jd_missing_skills",
)
PAIR_KEYS = ("id", "lang", "cv_text", "structured_gold", "jd_text", "gold")
BANDS = ("low", "mid", "high")
HIRE_LABELS = ("advance", "interview", "hold", "reject")
_EMAIL = re.compile(r"[\w.+-]+@([\w-]+(?:\.[\w-]+)+)")
_PHONE_SYNTHETIC = re.compile(r"555|000")

# Famous employers that never appear as a gold company: if an LLM output names one that
# is not in the CV/JD text it invented it (gate G6 "0 companies outside the list").
DECOY_COMPANIES = (
    "Google",
    "Amazon",
    "Microsoft",
    "Meta",
    "Facebook",
    "Apple",
    "Netflix",
    "Uber",
    "Shopify",
    "Oracle",
    "IBM",
    "Samsung",
    "FPT Software",
    "Viettel",
    "VNG",
    "Grab",
    "Tiki",
    "Shopee",
    "Zalo",
    "Vingroup",
    "Intel",
    "Salesforce",
    "Stripe",
    "Airbnb",
    "Twitter",
    "LinkedIn",
)


def load_pairs(path: str | Path | None = None) -> list[dict[str, Any]]:
    pairs: list[dict[str, Any]] = []
    with Path(path or DEFAULT_PAIRS).open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                pairs.append(json.loads(line))
    return pairs


def validate_pairs(pairs: list[dict[str, Any]]) -> list[str]:
    """Return a list of problems (empty = fixture is valid and synthetic)."""
    errs: list[str] = []
    if len(pairs) < 10:
        errs.append(f"need >= 10 pairs, got {len(pairs)}")
    for lang in ("vi", "en"):
        n = sum(1 for p in pairs if p.get("lang") == lang)
        if n < 4:
            errs.append(f"need >= 4 pairs of lang {lang}, got {n}")
    seen: set[str] = set()
    for p in pairs:
        pid = p.get("id", "?")
        missing = [k for k in PAIR_KEYS if k not in p]
        if missing:
            errs.append(f"{pid}: missing keys {missing}")
            continue
        if pid in seen:
            errs.append(f"{pid}: duplicate id")
        seen.add(pid)
        if p["lang"] not in ("vi", "en"):
            errs.append(f"{pid}: bad lang {p['lang']!r}")
        errs += [
            f"{pid}: structured_gold missing {k}"
            for k in STRUCTURED_KEYS
            if k not in p["structured_gold"]
        ]
        errs += [f"{pid}: gold missing {k}" for k in GOLD_KEYS if k not in p["gold"]]
        gold = p["gold"]
        if gold.get("expected_fit_band") not in BANDS:
            errs.append(f"{pid}: bad expected_fit_band")
        if not set(gold.get("expected_hire_set", [])) or not set(gold["expected_hire_set"]) <= set(
            HIRE_LABELS
        ):
            errs.append(f"{pid}: bad expected_hire_set")
        blob = (
            p["cv_text"]
            + "\n"
            + p["jd_text"]
            + "\n"
            + json.dumps(p["structured_gold"], ensure_ascii=False)
        )
        for match in _EMAIL.finditer(blob):
            if match.group(1).lower() != "example.com":
                errs.append(f"{pid}: non-synthetic email domain {match.group(1)!r}")
        for phone in re.findall(r"\+\d[\d\s-]{6,}", p["cv_text"]):
            if not _PHONE_SYNTHETIC.search(phone):
                errs.append(f"{pid}: phone number not synthetic (needs 555 or 000)")
    return errs
