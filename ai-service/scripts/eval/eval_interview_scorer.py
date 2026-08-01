"""Offline / live interview evaluation harness."""

from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path
from typing import Any

DATA = Path(__file__).resolve().parent / "data" / "interview_eval_golden.jsonl"
BASELINE = Path(__file__).resolve().parent / "baselines" / "interview_scorer.json"


def load_golden(path: Path = DATA) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rows.append(json.loads(line))
    return rows


def concept_f1(predicted: list[str], expected: list[str]) -> float:
    p = {c.strip().lower() for c in predicted if c}
    e = {c.strip().lower() for c in expected if c}
    if not p and not e:
        return 1.0
    if not p or not e:
        return 0.0
    inter = len(p & e)
    precision = inter / len(p)
    recall = inter / len(e)
    if precision + recall == 0:
        return 0.0
    return 2 * precision * recall / (precision + recall)


def offline_predict(row: dict[str, Any]) -> dict[str, Any]:
    """Deterministic stub scorer — must NOT copy `expected`.

    Uses answer/jd keyword heuristics so CI regressions in this function
    (or label drift) can move fit_accuracy away from baseline.
    """
    answer = str(row.get("answer") or "").lower()
    text = answer  # Score on candidate answer only — JD must not dominate fit.

    strong_cues = ("idempotent", "transaction", "event-driven", "schema", "ttl", "bridge network")
    partial_cues = ("restart", "logs", "increase memory", "popular", "fast learner")
    weak_cues = ("mysql because", "databases being fast", "hire me")

    matched: list[str] = []
    if any(c in text for c in strong_cues):
        fit = "strong_match"
        matched = [c for c in ("api design", "idempotency", "transactions") if c.split()[0] in text or c in text]
        if not matched:
            matched = ["api design"]
    elif any(c in text for c in weak_cues) and "restart" not in text:
        if "hire me" in text or "fast learner" in text:
            fit = "no_match"
            matched = []
        else:
            fit = "weak_match"
            matched = ["mysql"] if "mysql" in text else []
    elif any(c in text for c in partial_cues):
        fit = "partial_match"
        matched = [c for c in ("logging", "restart") if c in text]
    else:
        # Length / substance fallback
        words = len(answer.split())
        if words >= 40:
            fit = "partial_match"
            matched = ["substance"]
        elif words >= 15:
            fit = "weak_match"
            matched = []
        else:
            fit = "no_match"
            matched = []

    return {
        "expected_answer_fit": fit,
        "matched_concepts": matched,
    }


def score_offline(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Score offline_predict(row) against expected labels — never passthrough expected."""
    parse_ok = 0
    fit_ok = 0
    f1s: list[float] = []
    n = len(rows)
    for row in rows:
        expected = row.get("expected") or {}
        try:
            output = offline_predict(row)
            fit = str(output.get("expected_answer_fit", "")).strip().lower()
            if not fit:
                continue
            parse_ok += 1
            if fit == str(expected.get("expected_answer_fit", "")).strip().lower():
                fit_ok += 1
            f1s.append(
                concept_f1(
                    list(output.get("matched_concepts") or []),
                    list(expected.get("matched_concepts") or []),
                )
            )
        except Exception:
            continue
    fit_acc = fit_ok / n if n else 0.0
    parse_rate = parse_ok / n if n else 0.0
    mean_f1 = sum(f1s) / len(f1s) if f1s else 0.0
    return {
        "n": n,
        "parse_rate": parse_rate,
        "fit_accuracy": fit_acc,
        "concept_f1": mean_f1,
    }


def bootstrap_ci(values: list[float], *, n_boot: int = 1000, alpha: float = 0.05) -> tuple[float, float]:
    if not values:
        return 0.0, 1.0
    rng = random.Random(42)
    means: list[float] = []
    for _ in range(n_boot):
        sample = [values[rng.randrange(len(values))] for _ in range(len(values))]
        means.append(sum(sample) / len(sample))
    means.sort()
    lo = means[int(alpha / 2 * len(means))]
    hi = means[int((1 - alpha / 2) * len(means)) - 1]
    return lo, hi


def gate(
    current: dict[str, Any],
    baseline: dict[str, Any],
    *,
    min_n: int = 40,
    max_ci_width: float = 0.15,
) -> tuple[str, str]:
    """Return (status, message) where status is pass|fail|warn."""
    n = int(current.get("n") or 0)
    fit = float(current.get("fit_accuracy") or 0)
    base_fit = float(baseline.get("fit_accuracy") or 0)
    parse = float(current.get("parse_rate") or 0)
    base_parse = float(baseline.get("parse_rate") or 0)

    k = int(round(fit * n)) if n else 0
    bern = [1.0] * k + [0.0] * max(0, n - k)
    lo, hi = bootstrap_ci(bern)
    width = hi - lo

    if n < min_n or width > max_ci_width:
        return (
            "warn",
            f"insufficient power n={n} ci_width={width:.3f} (fit={fit:.3f} baseline={base_fit:.3f})",
        )

    delta = base_fit - fit
    if delta > 0.05 and (base_fit - hi) > 0:
        return "fail", f"fit_accuracy regression fit={fit:.3f} baseline={base_fit:.3f} ci=[{lo:.3f},{hi:.3f}]"
    if parse < base_parse - 0.05:
        return "fail", f"parse_rate regression parse={parse:.3f} baseline={base_parse:.3f}"
    return "pass", f"ok fit={fit:.3f} parse={parse:.3f} n={n}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", help="Reserved for live LLM scoring")
    parser.add_argument("--update-baseline", action="store_true")
    parser.add_argument(
        "--self-check-fail",
        action="store_true",
        help="Assert gate fails when predictions are all wrong (sanity)",
    )
    args = parser.parse_args(argv)

    rows = load_golden()

    if args.self_check_fail:
        # Force zero accuracy against baseline of 1.0-ish
        broken = {
            "n": len(rows),
            "parse_rate": 1.0,
            "fit_accuracy": 0.0,
            "concept_f1": 0.0,
        }
        baseline = {"n": len(rows), "parse_rate": 1.0, "fit_accuracy": 1.0, "concept_f1": 1.0}
        status, msg = gate(broken, baseline, min_n=1, max_ci_width=1.0)
        print(f"SELF-CHECK {status}: {msg}")
        return 0 if status == "fail" else 1

    metrics = score_offline(rows)
    print(json.dumps(metrics, indent=2))

    if args.update_baseline:
        BASELINE.parent.mkdir(parents=True, exist_ok=True)
        BASELINE.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
        print(f"Wrote baseline {BASELINE}")
        return 0

    if not BASELINE.exists():
        print("No baseline; writing initial baseline", file=sys.stderr)
        BASELINE.parent.mkdir(parents=True, exist_ok=True)
        BASELINE.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
        return 0

    baseline = json.loads(BASELINE.read_text(encoding="utf-8"))
    status, msg = gate(metrics, baseline)
    print(f"GATE {status}: {msg}")
    if status == "fail":
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
