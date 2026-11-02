"""HR briefing: de-duplication of merged briefing items."""

from __future__ import annotations

from ..models import (
    HrInterviewProbe,
    HrJdGap,
    HrJdWeakness,
    HrRiskFlag,
    HrStrengthItem,
)


def _dedupe_strengths(items: list[HrStrengthItem]) -> list[HrStrengthItem]:
    seen: set[str] = set()
    out: list[HrStrengthItem] = []
    for item in items:
        key = item.claim.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _dedupe_risks(items: list[HrRiskFlag]) -> list[HrRiskFlag]:
    seen: set[str] = set()
    out: list[HrRiskFlag] = []
    severity_rank = {"critical": 0, "major": 1, "minor": 2}
    for item in sorted(items, key=lambda f: severity_rank.get(f.severity, 9)):
        key = f"{item.code}:{item.description[:80]}".lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _dedupe_probes(items: list[HrInterviewProbe]) -> list[HrInterviewProbe]:
    seen: set[str] = set()
    out: list[HrInterviewProbe] = []
    for item in items:
        key = item.question.lower()[:80]
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _dedupe_gaps(items: list[HrJdGap]) -> list[HrJdGap]:
    seen: set[str] = set()
    out: list[HrJdGap] = []
    for item in items:
        key = item.requirement.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _dedupe_jd_weaknesses(items: list[HrJdWeakness]) -> list[HrJdWeakness]:
    seen: set[str] = set()
    out: list[HrJdWeakness] = []
    severity_rank = {"critical": 0, "major": 1, "minor": 2}
    for item in sorted(items, key=lambda w: severity_rank.get(w.severity, 9)):
        key = f"{item.category}:{item.description[:80]}".lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out
