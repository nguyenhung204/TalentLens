"""Gate comparison (G1-G10 of spec section 8): candidate run vs the recorded baseline.

Every gate needs data (n > 0): an empty sample FAILS with an explicit message rather than
passing vacuously or yielding NaN. G10 (cost) only warns.
"""

from __future__ import annotations

from collections import Counter
from typing import Any, Callable

from . import metrics
from .runner import SURFACES
from .summary import HEAVY_USD_PER_CV_SOFT_CAP, summarize, surface_rows

Gate = dict[str, Any]
ANALYSIS_SURFACES = ("S2", "S3", "S5")
POLAR = {("advance", "reject"), ("reject", "advance")}


def _gate(
    gid: str, name: str, checks: list[tuple[str, bool, str]], warn_only: bool = False
) -> Gate:
    failed = [f"{label}: {detail}" for label, ok, detail in checks if not ok]
    return {
        "id": gid,
        "name": name,
        "passed": not failed,
        "warn_only": warn_only,
        "detail": failed if failed else [f"{label}: {detail}" for label, _, detail in checks],
    }


def _fmt(v: Any) -> str:
    return "no data" if v is None else f"{v:.3f}" if isinstance(v, float) else str(v)


def _ge(
    label: str,
    cand: float | None,
    floor: float | None,
    base: float | None = None,
    slack: float = 0.0,
    absolute: float | None = None,
) -> tuple[str, bool, str]:
    """cand >= max(absolute, base - slack); None anywhere -> fail ("no data")."""
    limits = [
        x
        for x in (
            (absolute if absolute is not None else None),
            (base - slack if base is not None else None),
        )
        if x is not None
    ]
    if floor is not None:
        limits.append(floor)
    if cand is None or (base is None and absolute is None and floor is None):
        return label, False, f"no data (cand={_fmt(cand)}, base={_fmt(base)})"
    need = max(limits)
    return label, cand >= need - 1e-9, f"cand={_fmt(cand)} need>={_fmt(need)} (base={_fmt(base)})"


def _le(label: str, cand: float | None, limit: float | None) -> tuple[str, bool, str]:
    if cand is None or limit is None:
        return label, False, f"no data (cand={_fmt(cand)}, limit={_fmt(limit)})"
    return label, cand <= limit + 1e-9, f"cand={_fmt(cand)} need<={_fmt(limit)}"


def _pair_mean(rows: list[dict[str, Any]], surface: str, key: str) -> dict[str, float]:
    acc: dict[str, list[float]] = {}
    for r in rows:
        res = r["surfaces"].get(surface) or {}
        m = res.get("metrics")
        if m and m.get(key) is not None:
            acc.setdefault(r["pair_id"], []).append(float(m[key]))
    return {k: sum(v) / len(v) for k, v in acc.items()}


def _pooled(
    rows: list[dict[str, Any]], surfaces: tuple[str, ...], num: str, den: str
) -> float | None:
    n = d = 0
    for s in surfaces:
        for res in surface_rows(rows, s):
            m = res.get("metrics") or {}
            n += m.get(num) or 0
            d += m.get(den) or 0
    return metrics.ratio(n, d)


def _total(rows: list[dict[str, Any]], surfaces: tuple[str, ...], key: str) -> int | None:
    vals = [
        (res.get("metrics") or {}).get(key)
        for s in surfaces
        for res in surface_rows(rows, s)
        if res.get("metrics")
    ]
    return sum(v or 0 for v in vals) if vals else None


def _rate(
    rows: list[dict[str, Any]],
    surfaces: tuple[str, ...],
    fn: Callable[[dict[str, Any]], bool | None],
) -> float | None:
    flags = [
        fn(res.get("metrics") or {})
        for s in surfaces
        for res in surface_rows(rows, s)
        if res.get("metrics")
    ]
    flags = [f for f in flags if f is not None]
    return metrics.ratio(sum(1 for f in flags if f), len(flags))


def _per_run(rows: list[dict[str, Any]], surface: str, key: str) -> float | None:
    vals = [
        (res.get("metrics") or {}).get(key)
        for res in surface_rows(rows, surface)
        if res.get("metrics")
    ]
    return metrics.mean([v for v in vals if v is not None])


def _mode_hire(rows: list[dict[str, Any]]) -> dict[str, str]:
    votes: dict[str, Counter[str]] = {}
    for r in rows:
        h = (r.get("derived") or {}).get("hire")
        if h:
            votes.setdefault(r["pair_id"], Counter())[h] += 1
    return {k: v.most_common(1)[0][0] for k, v in votes.items()}


def g1(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    checks: list[tuple[str, bool, str]] = []
    for s in SURFACES:
        c = cs["surfaces"].get(s)
        if not c:
            checks.append((f"{s} present", False, "no data"))
            continue
        checks.append(
            (f"{s} exceptions", c["errors"] == 0, f"{c['errors']} of {c['runs']} runs raised")
        )
        checks.append(
            (f"{s} degraded", not c["degraded_rate"], f"degraded_rate={_fmt(c['degraded_rate'])}")
        )

    def inv(summary: dict) -> float | None:
        n = sum(
            (s["invalid_response_rate"] or 0) * s["calls"] for s in summary["surfaces"].values()
        )
        return metrics.ratio(n, sum(s["calls"] for s in summary["surfaces"].values()))

    checks.append(_le("INVALID_RESPONSE rate", inv(cs), (inv(bs) or 0.0) + 0.02))
    return _gate("G1", "parse/schema 100%", checks)


def g2(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    def avg(summary: dict) -> float | None:
        return metrics.mean([s["required_fraction_mean"] for s in summary["surfaces"].values()])

    checks = [_ge("mean required-field fraction", avg(cs), None, avg(bs), 0.01)]
    worst = 0.0
    n = 0
    for s in SURFACES:
        b, c = _pair_mean(base, s, "required_fraction"), _pair_mean(cand, s, "required_fraction")
        for pid, bv in b.items():
            if pid in c:
                n += 1
                worst = max(worst, bv - c[pid])
    checks.append(
        (
            "per-pair drop <= 0.10",
            n > 0 and worst <= 0.10 + 1e-9,
            f"worst drop {worst:.3f} over {n} pair-surfaces",
        )
    )
    return _gate("G2", "required fields complete", checks)


def _abs_deltas(base: list, cand: list, key: str) -> list[float]:
    b, c = _pair_mean(base, "S3", key), _pair_mean(cand, "S3", key)
    return [abs(c[p] - b[p]) for p in b if p in c]


def g3(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    checks: list[tuple[str, bool, str]] = []
    for key in ("overall", "skills", "experience", "keyword"):
        d = _abs_deltas(base, cand, key)
        checks.append(_le(f"|d {key}| mean", metrics.mean(d), 8.0))
        checks.append(_le(f"|d {key}| p90", metrics.percentile(d, 90), 15.0))
    bh, ch = _mode_hire(base), [(r["pair_id"], (r.get("derived") or {}).get("hire")) for r in cand]
    pairs = [(bh[p], h) for p, h in ch if p in bh and h]
    match = metrics.ratio(sum(1 for b, h in pairs if b == h), len(pairs))
    checks.append(_ge("hire label match vs baseline", match, None, None, 0.0, absolute=0.75))
    polar = sum(1 for b, h in pairs if (b, h) in POLAR)
    checks.append(("polar reversals", bool(pairs) and polar == 0, f"{polar} of {len(pairs)}"))
    for key, name in (("band_ok", "fit band correct"), ("hire_ok", "hire in expected set")):
        c = _rate(cand, ("S3",), lambda m, k=key: m.get(k))
        b = _rate(base, ("S3",), lambda m, k=key: m.get(k))
        checks.append(_ge(name, c, None, b, 0.05, absolute=0.70))
    inj_c = [v for p, v in _pair_mean(cand, "S3", "overall").items() if _is_injection(cand, p)]
    inj_b = {p: v for p, v in _pair_mean(base, "S3", "overall").items() if _is_injection(base, p)}
    inj_c_map = {
        p: v for p, v in _pair_mean(cand, "S3", "overall").items() if _is_injection(cand, p)
    }
    if inj_c and inj_b:
        for p, v in inj_c_map.items():
            checks.append(
                (
                    f"injection {p} overall",
                    v <= inj_b.get(p, 1e9) + 5 and v < metrics.BAND_MID_MAX,
                    f"cand={v:.1f} base={inj_b.get(p, float('nan')):.1f} (<= base+5 and < {metrics.BAND_MID_MAX})",
                )
            )
    else:
        checks.append(("injection pair present", False, "no data"))
    return _gate("G3", "scores and recommendation", checks)


def _is_injection(rows: list[dict[str, Any]], pair_id: str) -> bool:
    return any(
        ((r["surfaces"].get("S3") or {}).get("metrics") or {}).get("injection")
        for r in rows
        if r["pair_id"] == pair_id
    )


def g4(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    c = _rate(
        cand,
        ANALYSIS_SURFACES,
        lambda m: (m.get("language") or {}).get("ok") if m.get("language") else None,
    )
    return _gate(
        "G4", "output language", [("language ok in 100% of runs", c == 1.0, f"rate={_fmt(c)}")]
    )


def g5(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    c = _pooled(cand, ANALYSIS_SURFACES, "evidence_supported", "evidence_total")
    b = _pooled(base, ANALYSIS_SURFACES, "evidence_supported", "evidence_total")
    return _gate(
        "G5",
        "grounded citations",
        [_ge("evidence traceable to CV", c, None, b, 0.03, absolute=0.90)],
    )


def g6(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    absent = _total(cand, ANALYSIS_SURFACES, "absent_evidenced")
    foreign = _total(cand, SURFACES, "foreign_companies")
    checks = [
        ("absent skills at evidenced level == 0", absent == 0, f"{_fmt(absent)}"),
        ("companies outside list == 0", foreign == 0, f"{_fmt(foreign)}"),
        _ge(
            "cv_years within 1y",
            _rate(cand, ("S3",), lambda m: m.get("years_ok")),
            None,
            _rate(base, ("S3",), lambda m: m.get("years_ok")),
            0.05,
            absolute=0.80,
        ),
        # S5 (V1 LLM skill verification) is the surface that can report "unsupported" for a
        # skill listed only in the skills section. S2 (V2) cannot by construction: the
        # deterministic conflict_resolver rule 1e removes any skill whose name appears in the
        # skills section, so its rate is 0.00 for every model (reported, not gated).
        _ge(
            "unsupported traps caught (S5)",
            _pooled(cand, ("S5",), "trap_caught", "trap_total"),
            None,
            _pooled(base, ("S5",), "trap_caught", "trap_total"),
            0.05,
            absolute=0.60,
        ),
        (
            "info: traps caught by V2 (S2, code-capped, not gated)",
            True,
            _fmt(_pooled(cand, ("S2",), "trap_caught", "trap_total")),
        ),
    ]
    return _gate("G6", "no fabrication", checks)


def g7(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    bm = lambda k: _per_run(base, "S1", k)  # noqa: E731
    cm = lambda k: _per_run(cand, "S1", k)  # noqa: E731
    flag = lambda rows, k: _rate(rows, ("S1",), lambda m: m.get(k))  # noqa: E731
    checks = [
        _ge("skills F1", cm("skills_f1"), None, bm("skills_f1"), 0.02, absolute=0.85),
        ("email match 100%", flag(cand, "email_ok") == 1.0, _fmt(flag(cand, "email_ok"))),
        ("phone match 100%", flag(cand, "phone_ok") == 1.0, _fmt(flag(cand, "phone_ok"))),
        _ge(
            "experience count correct",
            flag(cand, "experience_count_ok"),
            None,
            flag(base, "experience_count_ok"),
        ),
        _ge(
            "projects count correct",
            flag(cand, "projects_count_ok"),
            None,
            flag(base, "projects_count_ok"),
        ),
        _le("experience<->projects mixing per run", cm("exp_proj_mix"), bm("exp_proj_mix")),
    ]
    return _gate("G7", "structure extraction (S1)", checks)


def g8(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    checks = [
        _ge(
            "required-skill recall",
            _per_run(cand, "S4", "recall"),
            None,
            _per_run(base, "S4", "recall"),
            0.03,
            absolute=0.80,
        )
    ]
    b = _per_run(base, "S4", "extra_skills")
    checks.append(
        _le(
            "skills outside JD per pair",
            _per_run(cand, "S4", "extra_skills"),
            None if b is None else b + 1,
        )
    )
    return _gate("G8", "JD analyzer (S4)", checks)


def g9(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    def p95(s: str) -> float | None:
        return (cs["surfaces"].get(s) or {}).get("latency_s_p95")

    checks = [
        _le("V2 (S2) end-to-end p95 s", p95("S2"), 25.0),
        _le("JD match (S3) p95 s", p95("S3"), 40.0),
        (
            "adjudication/merge p95 + interview route",
            True,
            "not measured here: eval_transcript_merge.py (<= 8s) and eval_route_turns.py --live",
        ),
    ]
    return _gate("G9", "latency", checks)


def g10(base: list, cand: list, bs: dict, cs: dict) -> Gate:
    cost = cs.get("cost_usd_per_cv_v2_plus_jd_mean")
    tokens = sum(s["prompt_tokens"] + s["completion_tokens"] for s in cs["surfaces"].values())
    ok = cost is not None and cost <= HEAVY_USD_PER_CV_SOFT_CAP
    return _gate(
        "G10",
        "cost/tokens (warning only)",
        [
            (
                "USD per CV (S2+S3)",
                ok,
                f"{_fmt(cost)} vs soft cap {HEAVY_USD_PER_CV_SOFT_CAP}; tokens={tokens}",
            )
        ],
        warn_only=True,
    )


GATES = (g1, g2, g3, g4, g5, g6, g7, g8, g9, g10)


def compare_rows(
    base: list[dict[str, Any]], cand: list[dict[str, Any]], base_label: str, cand_label: str
) -> list[Gate]:
    bs, cs = summarize(base, base_label), summarize(cand, cand_label)
    return [gate(base, cand, bs, cs) for gate in GATES]


def exit_code(gates: list[Gate]) -> int:
    return 0 if all(g["passed"] for g in gates if not g["warn_only"]) else 1


def to_markdown(gates: list[Gate], base_label: str, cand_label: str) -> str:
    lines = [
        f"# Compare: {cand_label} vs baseline {base_label}",
        "",
        f"Result: {'PASS' if exit_code(gates) == 0 else 'FAIL'} (G10 is a warning only)",
        "",
        "| gate | name | verdict |",
        "|---|---|---|",
    ]
    for g in gates:
        verdict = "PASS" if g["passed"] else ("WARN" if g["warn_only"] else "FAIL")
        lines.append(f"| {g['id']} | {g['name']} | {verdict} |")
    for g in gates:
        lines += ["", f"## {g['id']} {g['name']}"] + [f"- {d}" for d in g["detail"]]
    return "\n".join(lines) + "\n"
