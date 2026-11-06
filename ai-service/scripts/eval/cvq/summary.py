"""Aggregate run records into per-surface tables, the G0 baseline check and the noise report."""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path
from typing import Any

from . import fixtures, metrics
from .pricing import PRICE_DATE
from .runner import BASELINE_PRIMARY_MODEL, SURFACES, load_rows

HEAVY_USD_PER_CV_SOFT_CAP = 0.30


def rescore_rows(rows: list[dict[str, Any]], pairs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Recompute every surface's metrics from the stored outputs with the CURRENT metric code.

    Baseline and candidate are then always scored by the same code even if the metric
    definitions were refined after the baseline was recorded. ``required_fraction`` (needs the
    dataclass of the original run) and the derived hire label are kept as recorded.
    """
    by_id = {p["id"]: p for p in pairs}
    for row in rows:
        pair = by_id.get(row["pair_id"])
        if pair is None:
            continue
        for name, res in row["surfaces"].items():
            if res.get("output") is None or res.get("metrics") is None:
                continue
            fraction = res["metrics"].get("required_fraction")
            hire = row.get("derived", {}).get("hire") if name == "S3" else None
            res["metrics"] = metrics.metrics_for(name, res["output"], pair, hire)
            if name != "S1":
                res["metrics"]["required_fraction"] = fraction
            if name == "S3" and res["metrics"].get("analysis_failed"):
                res["degraded"] = True
    return rows


def load_label_rows(
    directory: str | Path,
    label: str,
    pairs: list[dict[str, Any]] | None = None,
    rescore: bool = True,
) -> list[dict[str, Any]]:
    """All rep files of one label, ordered by rep then pair (metrics rescored by default)."""
    paths = sorted(
        Path(directory).glob(f"run-{label}-rep*.jsonl"),
        key=lambda p: int(re.search(r"rep(\d+)", p.name).group(1)),  # type: ignore[union-attr]
    )
    rows: list[dict[str, Any]] = []
    for path in paths:
        rows += load_rows(path)
    if rescore and rows:
        rescore_rows(rows, pairs if pairs is not None else fixtures.load_pairs())
    return rows


def surface_rows(rows: list[dict[str, Any]], surface: str) -> list[dict[str, Any]]:
    return [r["surfaces"][surface] for r in rows if surface in r.get("surfaces", {})]


def _rate(flags: list[bool | None]) -> float | None:
    vals = [f for f in flags if f is not None]
    return metrics.ratio(sum(1 for f in vals if f), len(vals))


def _m(res: list[dict[str, Any]], key: str) -> list[Any]:
    return [r["metrics"].get(key) for r in res if r.get("metrics")]


def _sum_ratio(res: list[dict[str, Any]], num: str, den: str) -> float | None:
    ms = [r["metrics"] for r in res if r.get("metrics")]
    return metrics.ratio(sum(m.get(num) or 0 for m in ms), sum(m.get(den) or 0 for m in ms))


def surface_metrics(surface: str, res: list[dict[str, Any]]) -> dict[str, Any]:
    if surface == "S1":
        return {
            "skills_f1": metrics.mean(_m(res, "skills_f1")),
            "email_ok": _rate(_m(res, "email_ok")),
            "phone_ok": _rate(_m(res, "phone_ok")),
            "experience_count_ok": _rate(_m(res, "experience_count_ok")),
            "projects_count_ok": _rate(_m(res, "projects_count_ok")),
            "exp_proj_mix": sum(v or 0 for v in _m(res, "exp_proj_mix")),
            "foreign_companies": sum(v or 0 for v in _m(res, "foreign_companies")),
        }
    if surface == "S3":
        return {
            "overall_mean": metrics.mean(_m(res, "overall")),
            "band_ok": _rate(_m(res, "band_ok")),
            "hire_ok": _rate(_m(res, "hire_ok")),
            "years_ok": _rate(_m(res, "years_ok")),
            "absent_evidenced": sum(v or 0 for v in _m(res, "absent_evidenced")),
            "evidence_rate": _sum_ratio(res, "evidence_supported", "evidence_total"),
            "language_ok": _rate([(m or {}).get("ok") for m in _m(res, "language")]),
            "missing_flag_rate": _sum_ratio(res, "missing_flagged", "missing_total"),
            "foreign_companies": sum(v or 0 for v in _m(res, "foreign_companies")),
        }
    if surface == "S4":
        return {
            "recall": metrics.mean(_m(res, "recall")),
            "extra_skills_mean": metrics.mean(_m(res, "extra_skills")),
        }
    out = {
        "trap_catch_rate": _sum_ratio(res, "trap_caught", "trap_total"),
        "absent_evidenced": sum(v or 0 for v in _m(res, "absent_evidenced")),
        "evidence_rate": _sum_ratio(res, "evidence_supported", "evidence_total"),
        "language_ok": _rate([(m or {}).get("ok") for m in _m(res, "language")]),
        "foreign_companies": sum(v or 0 for v in _m(res, "foreign_companies")),
    }
    if surface == "S5":
        # known quirk (spec 2.1.2): the V1 skill-verification prompt asks for a JSON array but the
        # parser only accepts objects, so this agent usually fails; reported, never hidden.
        out["skill_verification_failed_rate"] = _rate(
            [
                any("Skill verification agent failed" in x for x in r.get("log_samples", []))
                for r in res
            ]
        )
    return out


def summarize(rows: list[dict[str, Any]], label: str) -> dict[str, Any]:
    """Per-surface parse/completeness/latency/tokens table plus model-served accounting."""
    out: dict[str, Any] = {
        "label": label,
        "runs": len(rows),
        "pairs": len({r["pair_id"] for r in rows}),
        "reps": len({r["rep"] for r in rows}),
        "price_date": PRICE_DATE,
        "surfaces": {},
    }
    served: Counter[str] = Counter()
    statuses: Counter[str] = Counter()
    all_calls: list[dict[str, Any]] = []
    for surface in SURFACES:
        res = surface_rows(rows, surface)
        if not res:
            continue
        calls = [c for r in res for c in r["calls"]]
        all_calls += calls
        invalid = sum(r["log_counts"].get("invalid", 0) for r in res)
        out["surfaces"][surface] = {
            "runs": len(res),
            "parse_rate": metrics.ratio(sum(1 for r in res if r["ok"]), len(res)),
            "errors": sum(1 for r in res if not r["ok"]),
            "degraded_rate": metrics.ratio(sum(1 for r in res if r["degraded"]), len(res)),
            "invalid_response_rate": metrics.ratio(invalid, len(calls)),
            "required_fraction_mean": metrics.mean(_m(res, "required_fraction")),
            "latency_s_p50": _s(
                metrics.percentile([r.get("duration_net_ms", r["duration_ms"]) for r in res], 50)
            ),
            "latency_s_p95": _s(
                metrics.percentile([r.get("duration_net_ms", r["duration_ms"]) for r in res], 95)
            ),
            "call_latency_s_p95": _s(metrics.percentile([c["latency_ms"] for c in calls], 95)),
            "calls": len(calls),
            "paced_wait_s": round(sum(r.get("paced_wait_ms", 0) for r in res) / 1000, 1),
            "prompt_tokens": sum(c.get("prompt_tokens") or 0 for c in calls),
            "completion_tokens": sum(c.get("completion_tokens") or 0 for c in calls),
            "reasoning_tokens": sum(c.get("reasoning_tokens") or 0 for c in calls),
            "cost_usd": sum(r.get("cost_micro_usd", 0) for r in res) / 1e6,
            "metrics": surface_metrics(surface, res),
        }
    explicit = _explicit_other_model_calls(rows)
    for c in all_calls:
        statuses[str(c["status"])] += 1
        if c["status"] == 200:
            served[str(c["model_served"])] += 1
    ok_calls = sum(served.values())
    chain_ok = [c for c in all_calls if c["status"] == 200 and id(c) not in explicit]
    out["calls_total"] = len(all_calls)
    out["calls_status"] = dict(statuses)
    out["limit_kinds"] = dict(
        Counter(str(c.get("limit_kind")) for c in all_calls if c["status"] == 429)
    )
    out["models_served"] = dict(served)
    out["primary_share_all_calls"] = metrics.ratio(served.get(BASELINE_PRIMARY_MODEL, 0), ok_calls)
    out["explicit_fast_model_calls"] = len(explicit)
    # G0 share: calls that asked for the default (primary) model or fell back from it; excludes
    # the V1 agents that hard-code gpt-oss-20b on purpose (context_matcher, interview generator).
    out["primary_share"] = metrics.ratio(
        sum(1 for c in chain_ok if c["model_served"] == BASELINE_PRIMARY_MODEL), len(chain_ok)
    )
    per_cv = [
        sum(r["surfaces"][s].get("cost_micro_usd", 0) for s in ("S2", "S3") if s in r["surfaces"])
        / 1e6
        for r in rows
    ]
    out["cost_usd_per_cv_v2_plus_jd_mean"] = metrics.mean(per_cv)
    return out


def _explicit_other_model_calls(rows: list[dict[str, Any]]) -> set[int]:
    """ids of calls that requested a non-primary model with no earlier failed try of the same prompt."""
    explicit: set[int] = set()
    for r in rows:
        for res in r["surfaces"].values():
            seen: set[str | None] = set()
            for c in res["calls"]:
                sha = c.get("prompt_sha")
                if c.get("model_requested") != BASELINE_PRIMARY_MODEL and sha not in seen:
                    explicit.add(id(c))
                seen.add(sha)
    return explicit


def _s(ms: float | None) -> float | None:
    return None if ms is None else round(ms / 1000, 2)


def noise_report(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Mean absolute deviation across reps of the same pair (how noisy is the baseline itself)."""

    def mad_by_pair(extract: Any) -> float | None:
        per_pair: dict[str, list[float]] = {}
        for r in rows:
            val = extract(r)
            if val is not None:
                per_pair.setdefault(r["pair_id"], []).append(float(val))
        devs = []
        for vals in per_pair.values():
            if len(vals) >= 2:
                mu = sum(vals) / len(vals)
                devs += [abs(v - mu) for v in vals]
        return metrics.mean(devs)

    def s3(r: dict[str, Any], key: str) -> Any:
        m = (r["surfaces"].get("S3") or {}).get("metrics")
        return m.get(key) if m else None

    def s2conf(r: dict[str, Any]) -> Any:
        out = (r["surfaces"].get("S2") or {}).get("output")
        return out.get("analysis_confidence") if out else None

    hires: dict[str, set[str]] = {}
    for r in rows:
        h = r.get("derived", {}).get("hire")
        if h:
            hires.setdefault(r["pair_id"], set()).add(h)
    return {
        "s3_overall_score_mad": mad_by_pair(lambda r: s3(r, "overall")),
        "s3_skills_score_mad": mad_by_pair(lambda r: s3(r, "skills")),
        "s2_analysis_confidence_mad": mad_by_pair(s2conf),
        "hire_label_changes_across_reps": sum(1 for v in hires.values() if len(v) > 1),
        "pairs_with_hire": len(hires),
    }


def check_g0(
    rows: list[dict[str, Any]], summary: dict[str, Any], min_pairs: int = 10, min_reps: int = 3
) -> list[str]:
    """Return failure reasons for gate G0 (empty list = the baseline is valid)."""
    fails: list[str] = []
    if summary["pairs"] < min_pairs:
        fails.append(f"only {summary['pairs']} pairs (< {min_pairs})")
    if summary["reps"] < min_reps:
        fails.append(f"only {summary['reps']} reps (< {min_reps})")
    expected = summary["pairs"] * summary["reps"]
    if summary["runs"] < expected:
        fails.append(f"incomplete runs: {summary['runs']} of {expected}")
    errors = sum(s["errors"] for s in summary["surfaces"].values())
    if errors:
        fails.append(f"{errors} surface run(s) raised an unhandled error")
    missing = [s for s in SURFACES if s not in summary["surfaces"]]
    if missing:
        fails.append(f"surfaces missing from the run: {missing}")
    share = summary["primary_share"]
    if share is None:
        fails.append("no successful calls recorded (cannot compute primary-model share)")
    elif share < 0.90:
        fails.append(f"primary-model share {share:.3f} < 0.90 (served: {summary['models_served']})")
    return fails


def _f(v: Any, nd: int = 3) -> str:
    return "n/a" if v is None else f"{v:.{nd}f}" if isinstance(v, float) else str(v)


def to_markdown(summary: dict[str, Any], noise: dict[str, Any], g0_fails: list[str]) -> str:
    lines = [
        f"# Baseline summary: {summary['label']}",
        "",
        f"runs={summary['runs']} pairs={summary['pairs']} reps={summary['reps']} calls={summary['calls_total']}",
        f"models served: {summary['models_served']}  primary share (G0, chain calls): {_f(summary['primary_share'])}"
        f"  (all calls: {_f(summary['primary_share_all_calls'])}; explicit gpt-oss-20b calls by V1 agents: "
        f"{summary['explicit_fast_model_calls']})",
        f"429 limit kinds: {summary['limit_kinds']}",
        f"call statuses: {summary['calls_status']}",
        "",
        f"G0: {'PASS' if not g0_fails else 'FAIL - ' + '; '.join(g0_fails)}",
        "",
        "| surface | runs | parse | degraded | invalid | completeness | lat p50 s | lat p95 s | tok in | tok out | USD |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for name, s in summary["surfaces"].items():
        lines.append(
            f"| {name} | {s['runs']} | {_f(s['parse_rate'])} | {_f(s['degraded_rate'])} | "
            f"{_f(s['invalid_response_rate'])} | {_f(s['required_fraction_mean'])} | {_f(s['latency_s_p50'], 1)} | "
            f"{_f(s['latency_s_p95'], 1)} | {s['prompt_tokens']} | {s['completion_tokens']} | {_f(s['cost_usd'], 4)} |"
        )
    lines += ["", "## Surface metrics"]
    for name, s in summary["surfaces"].items():
        lines.append(f"- {name}: " + ", ".join(f"{k}={_f(v)}" for k, v in s["metrics"].items()))
    lines += ["", "## Noise across reps (mean absolute deviation)"]
    lines += [f"- {k}: {_f(v)}" for k, v in noise.items()]
    lines.append(
        f"\nCost/CV (S2+S3) mean: {_f(summary['cost_usd_per_cv_v2_plus_jd_mean'], 4)} USD "
        f"(prices dated {summary['price_date']}, soft cap {HEAVY_USD_PER_CV_SOFT_CAP})"
    )
    return "\n".join(lines) + "\n"
