"""``term-groups``: ter_cs split into prompted / held-out terms + gate Q6 (job 008).

Host-only, stdlib-only. Reads the per-clip ``results-rep*.jsonl`` of a baseline
and a candidate, checks they add up to the frozen summaries, and writes a
Markdown + JSON report. It never touches ``report.py`` or the baseline summary.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from . import metrics

EPS = 1e-9
SRC_DIR = Path(__file__).resolve().parents[3] / "src"
GROUPS = ("primed", "heldout")


class IntegrityError(Exception):
    """The per-clip files do not add up to the summary they are paired with."""


def prompt_items() -> list[str]:
    """Items of the production prompt for the bench's session hotwords (vi)."""
    if str(SRC_DIR) not in sys.path:
        sys.path.insert(0, str(SRC_DIR))
    from audio.transcription.config import build_initial_prompt  # noqa: PLC0415

    from . import corpus  # noqa: PLC0415

    prompt = build_initial_prompt("vi", corpus.SESSION_HOTWORDS)
    parts = [p.strip().rstrip(".").strip() for p in prompt.split(",")]
    return [p for p in parts if p]


def load_results(results_dir: str | Path) -> list[list[dict[str, Any]]]:
    reps = []
    for f in sorted(Path(results_dir).glob("results-rep*.jsonl")):
        lines = f.read_text(encoding="utf-8").splitlines()
        reps.append([json.loads(line) for line in lines if line.strip()])
    return reps


def side_report(
    summary: dict[str, Any], results_dir: str | Path, items: list[str], name: str
) -> dict[str, Any]:
    reps = load_results(results_dir)
    if len(reps) != int(summary.get("reps", -1)):
        raise IntegrityError(
            f"{name}: {len(reps)} result file(s) but summary reps={summary.get('reps')}"
        )
    per_rep = [metrics.term_group_counts(rows, items) for rows in reps]
    mean_err = {g: sum(r[g]["errors"] for r in per_rep) / len(per_rep) for g in GROUPS}
    mean_tot = {g: sum(r[g]["total"] for r in per_rep) / len(per_rep) for g in GROUPS}
    rep_tot = [sum(r[g]["total"] for g in GROUPS) for r in per_rep]
    rep_ter = [
        (sum(r[g]["errors"] for g in GROUPS) / tot) if tot else 0.0
        for r, tot in zip(per_rep, rep_tot)
    ]
    ter_all = sum(rep_ter) / len(rep_ter)
    n_terms = sum(rep_tot) / len(rep_tot)
    overall = summary["metrics"]["overall"]
    if abs(ter_all - float(overall["ter_cs"])) > EPS:
        raise IntegrityError(
            f"{name}: groups give ter_cs={ter_all:.6f}, summary has {overall['ter_cs']:.6f}"
        )
    if abs(n_terms - float(overall["n_terms"])) > EPS:
        raise IntegrityError(
            f"{name}: groups give n_terms={n_terms}, summary has {overall['n_terms']}"
        )
    ter = {g: (mean_err[g] / mean_tot[g] if mean_tot[g] else 0.0) for g in GROUPS}
    return {
        "per_rep": per_rep,
        "errors": mean_err,
        "total": mean_tot,
        "ter": ter,
        "ter_cs": ter_all,
    }


def gate_q6(
    base: dict[str, Any], cand: dict[str, Any], baseline_summary: dict[str, Any]
) -> tuple[bool, str]:
    b, c = base["ter"]["heldout"], cand["ter"]["heldout"]
    noise = float((baseline_summary.get("noise") or {}).get("ter_cs", 0.0))
    if b >= 0.10:
        limit, mode = 0.90 * b, "relative 0.90x, base>=0.10"
    else:
        limit, mode = b + noise, "base+noise"
    ok = c <= limit + EPS
    return ok, f"ter_cs_heldout: base={b:.4f} cand={c:.4f} limit<={limit:.4f} ({mode})"


def _rel(b: float, c: float) -> str:
    return f"{(c - b) / b * 100:+.0f}%" if b else "-"


def render(
    items: list[str], base: dict[str, Any], cand: dict[str, Any], ok: bool, detail: str
) -> str:
    lines = [
        "# TER_cs by prompt group (job 008, B-TG)",
        "",
        f"Prompt items ({len(items)}): " + ", ".join(items),
        "",
        "| group | terms (mean/rep) | baseline errors | baseline TER | candidate errors "
        "| candidate TER | relative |",
        "|---|---|---|---|---|---|---|",
    ]
    for g in GROUPS:
        lines.append(
            f"| {g} | {base['total'][g]:g} | {base['errors'][g]:g} | {base['ter'][g]:.4f} | "
            f"{cand['errors'][g]:g} | {cand['ter'][g]:.4f} | "
            f"{_rel(base['ter'][g], cand['ter'][g])} |"
        )
    lines.append(
        f"| all (= ter_cs) | {sum(base['total'].values()):g} | "
        f"{sum(base['errors'].values()):g} | {base['ter_cs']:.4f} | "
        f"{sum(cand['errors'].values()):g} | {cand['ter_cs']:.4f} | "
        f"{_rel(base['ter_cs'], cand['ter_cs'])} |"
    )
    lines += [
        "",
        "Info (no gate): ter_cs_primed "
        f"base={base['ter']['primed']:.4f} cand={cand['ter']['primed']:.4f}",
        "",
        f"GATE Q6 {'PASS' if ok else 'FAIL'} {detail}",
        "",
        "Scope: `heldout` is the only figure that speaks for English terms in general; "
        "`primed` and the combined ter_cs only hold for terms inside the static list or the "
        "session hotwords. TTS audio, no AEC/NS/AGC.",
        "",
    ]
    return "\n".join(lines)


def run(args: Any) -> int:
    baseline_summary = json.loads(Path(args.baseline_summary).read_text(encoding="utf-8"))
    candidate_summary = json.loads(Path(args.candidate_summary).read_text(encoding="utf-8"))
    items = prompt_items()
    try:
        base = side_report(baseline_summary, args.baseline_results, items, "baseline")
        cand = side_report(candidate_summary, args.candidate_results, items, "candidate")
    except IntegrityError as exc:
        print(f"INTEGRITY FAIL: {exc}")
        return 2
    ok, detail = gate_q6(base, cand, baseline_summary)
    out = Path(args.out)
    out.write_text(render(items, base, cand, ok, detail), encoding="utf-8")
    payload = {
        "prompt_items": items,
        "baseline": base,
        "candidate": cand,
        "gate_q6": {"pass": ok, "detail": detail},
    }
    out.with_suffix(".json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"GATE Q6 {'PASS' if ok else 'FAIL'} {detail}")
    print(
        f"INFO ter_cs_primed base={base['ter']['primed']:.4f} "
        f"cand={cand['ter']['primed']:.4f}; ter_cs_heldout "
        f"base={base['ter']['heldout']:.4f} cand={cand['ter']['heldout']:.4f}"
    )
    return 0 if ok else 1
