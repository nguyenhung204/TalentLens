"""Rich-media transcript merge/adjudication harness (spec T6).

Runs the production ``merge_transcripts`` and ``adjudicate_transcript`` over synthetic
live-vs-offline transcript pairs (data/transcript_pairs.jsonl; ASR garbles such as
"nốt dây S" / "Pusker SQL" / "Kubernetis") and measures

  * validator violations: raw model proposals the deterministic validator rejects, and
    (must be 0) final outputs that would still violate it,
  * term-fix rate: share of pairs whose final text contains every correct glossary term
    and none of the garbled ones,
  * call latency p50/p95 (limit 8s, the adjudication timeout is 12s).

  run      call the LLM ``--reps`` times per pair and write run-<label>.jsonl + summary
  compare  baseline vs candidate: 0 violations, term-fix >= max(0.66, baseline - 0.10), p95 <= 8s

No API key is read into a variable or printed; artifacts hold no headers.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

_AI_SERVICE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_AI_SERVICE / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from cvq import metrics  # noqa: E402
from cvq.envutil import has_env, load_env_file  # noqa: E402
from cvq.recorder import CallRecorder, Pacer, redact  # noqa: E402
from cvq.runner import write_json_atomic, write_jsonl_atomic  # noqa: E402

DEFAULT_PAIRS = Path(__file__).resolve().parent / "data" / "transcript_pairs.jsonl"
MIN_PAIRS, MIN_PER_LANG = 8, 4
P95_LIMIT_S = 8.0


def load_pairs(path: Path = DEFAULT_PAIRS) -> list[dict[str, Any]]:
    return [
        json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()
    ]


def validate_pairs(pairs: list[dict[str, Any]]) -> list[str]:
    errs: list[str] = []
    if len(pairs) < MIN_PAIRS:
        errs.append(f"need >= {MIN_PAIRS} pairs, got {len(pairs)}")
    for lang in ("vi", "en"):
        if sum(1 for p in pairs if p.get("lang") == lang) < MIN_PER_LANG:
            errs.append(f"need >= {MIN_PER_LANG} {lang} pairs")
    for p in pairs:
        missing = [
            k
            for k in (
                "id",
                "lang",
                "question",
                "candidate_name",
                "context",
                "live",
                "offline",
                "correct_terms",
                "garbled_terms",
            )
            if k not in p
        ]
        if missing:
            errs.append(f"{p.get('id', '?')}: missing {missing}")
    text = json.dumps(pairs, ensure_ascii=False)
    for needed in ("nốt dây S", "Pusker SQL", "Kubernetis"):
        if needed not in text:
            errs.append(f"missing required garble example {needed!r}")
    return errs


def glossary_of(pair: dict[str, Any]) -> str:
    return "\n".join(
        part for part in (pair["candidate_name"], pair["question"], pair["context"][:1400]) if part
    )


def term_fixed(text: str | None, pair: dict[str, Any]) -> bool | None:
    """True when every correct term is present and no garbled term remains; None = no data."""
    if not pair["correct_terms"]:
        return None
    if not text:
        return False
    low = text.casefold()
    return all(t.casefold() in low for t in pair["correct_terms"]) and not any(
        g.casefold() in low for g in pair["garbled_terms"]
    )


def _capture(client: Any, bag: list[dict[str, Any]]) -> Any:
    """Wrap ``client.generate_json`` to keep the raw model proposal (never the key)."""
    original = client.generate_json

    def wrapped(**kwargs: Any) -> Any:
        entry: dict[str, Any] = {
            "kind": "merge" if "reconcile" in kwargs.get("system_prompt", "") else "adjudication",
            "raw": None,
            "error": None,
        }
        bag.append(entry)
        try:
            entry["raw"] = original(**kwargs)
            return entry["raw"]
        except Exception as exc:  # the production code swallows this; we keep the type
            entry["error"] = redact(f"{type(exc).__name__}: {exc}")[:160]
            raise

    client.generate_json = wrapped
    return client


def run_pair(pair: dict[str, Any], rec: CallRecorder, rep: int) -> dict[str, Any]:
    from audit.rich_media import transcript_adjudication as adj
    from audit.rich_media import transcript_merge as mrg

    adj._client.cache_clear()
    client = adj._client()
    row: dict[str, Any] = {"pair_id": pair["id"], "lang": pair["lang"], "rep": rep}
    if client is None:
        row.update(ok=False, error="no LLM client (key missing)", calls=[])
        return row
    bag: list[dict[str, Any]] = []
    _capture(client, bag)
    rec.set_tag(f"TR|{pair['id']}|{rep}")
    rec.harvest()
    kwargs = dict(
        live=pair["live"],
        offline=pair["offline"],
        question=pair["question"],
        candidate_name=pair["candidate_name"],
        cv_and_jd_context=pair["context"],
    )
    merged = mrg.merge_transcripts(**kwargs)
    adjudicated = adj.adjudicate_transcript(**kwargs)
    calls, _ = rec.harvest()
    glossary = glossary_of(pair)
    raw_violations = 0
    raw_total = 0
    for entry in bag:
        raw = entry["raw"]
        if not isinstance(raw, dict):
            continue
        raw_total += 1
        text = str(raw.get("text", "")).strip()
        if entry["kind"] == "merge":
            raw_violations += (
                0 if mrg.is_faithful_merge(pair["live"], pair["offline"], text, glossary) else 1
            )
        else:
            base = (
                pair["live"] if str(raw.get("selected", "")).lower() == "live" else pair["offline"]
            )
            raw_violations += 0 if adj._is_conservative_repair(base.strip(), text, glossary) else 1
    final = merged or adjudicated
    output_violation = False
    if merged is not None and not mrg.is_faithful_merge(
        pair["live"], pair["offline"], merged.text, glossary
    ):
        output_violation = True
    if merged is None and adjudicated is not None:
        output_violation = not any(
            adj._is_conservative_repair(pair[side].strip(), adjudicated.text, glossary)
            for side in ("live", "offline")
        )
    row.update(
        ok=True,
        error=None,
        merged=merged.text if merged else None,
        adjudicated=adjudicated.text if adjudicated else None,
        adjudicated_source=adjudicated.source if adjudicated else None,
        final_source="merge" if merged else ("adjudication" if adjudicated else None),
        term_fixed=term_fixed(final.text if final else None, pair),
        decision_none=final is None,
        raw_proposals=raw_total,
        raw_violations=raw_violations,
        output_violation=output_violation,
        llm_errors=[e["error"] for e in bag if e["error"]],
        calls=calls,
    )
    return row


def summarize(rows: list[dict[str, Any]], label: str) -> dict[str, Any]:
    ok = [r for r in rows if r.get("ok")]
    calls = [c for r in ok for c in r["calls"]]
    served: dict[str, int] = {}
    for c in calls:
        if c["status"] == 200:
            served[str(c["model_served"])] = served.get(str(c["model_served"]), 0) + 1
    fixed = [r["term_fixed"] for r in ok if r.get("term_fixed") is not None]
    return {
        "label": label,
        "runs": len(rows),
        "pairs": len({r["pair_id"] for r in rows}),
        "errors": len(rows) - len(ok),
        "term_fix_rate": metrics.ratio(sum(1 for f in fixed if f), len(fixed)),
        "decision_none_rate": metrics.ratio(sum(1 for r in ok if r["decision_none"]), len(ok)),
        "output_violations": sum(1 for r in ok if r["output_violation"]),
        "raw_violation_rate": metrics.ratio(
            sum(r["raw_violations"] for r in ok), sum(r["raw_proposals"] for r in ok)
        ),
        "call_latency_s_p50": _s(metrics.percentile([c["latency_ms"] for c in calls], 50)),
        "call_latency_s_p95": _s(metrics.percentile([c["latency_ms"] for c in calls], 95)),
        "calls": len(calls),
        "call_statuses": _count(str(c["status"]) for c in calls),
        "models_served": served,
        "prompt_tokens": sum(c.get("prompt_tokens") or 0 for c in calls),
        "completion_tokens": sum(c.get("completion_tokens") or 0 for c in calls),
    }


def _s(ms: float | None) -> float | None:
    return None if ms is None else round(ms / 1000, 2)


def _count(items: Any) -> dict[str, int]:
    out: dict[str, int] = {}
    for item in items:
        out[item] = out.get(item, 0) + 1
    return out


def cmd_run(args: argparse.Namespace) -> int:
    pairs = load_pairs(Path(args.pairs))
    problems = validate_pairs(pairs)
    if problems:
        print("FIXTURE INVALID:\n  " + "\n  ".join(problems))
        return 2
    load_env_file(args.env_file)
    key_var = "GROQ_API_KEY" if args.provider == "groq" else "OPENAI_API_KEY"
    if not has_env(key_var):
        print(f"{key_var} is not set")
        return 2
    if args.provider == "groq":
        # Mirror the rich-media-worker service in docker-compose (GROQ_MODEL default gpt-oss-120b).
        for name in ("OPENAI_API_KEY", "INTERVIEW_LLM_API_KEY", "RICH_MEDIA_ADJUDICATION_MODEL"):
            os.environ.pop(name, None)
        os.environ.setdefault("GROQ_MODEL", "openai/gpt-oss-120b")
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    pace = args.pace_tpm if args.pace_tpm is not None else (8000 if args.provider == "groq" else 0)
    rec = CallRecorder(Pacer(tpm_limit=pace) if pace > 0 else None)
    rec.install()
    rows: list[dict[str, Any]] = []
    try:
        for rep in range(1, args.reps + 1):
            for pair in pairs:
                row = run_pair(pair, rec, rep)
                rows.append(row)
                write_jsonl_atomic(out_dir / f"run-{args.label}.jsonl", rows)
                print(
                    f"rep{rep} {pair['id']}: ok={row.get('ok')} final={row.get('final_source')} fixed={row.get('term_fixed')}"
                    f" raw_viol={row.get('raw_violations')}"
                )
                time.sleep(args.pause_seconds)
    finally:
        rec.uninstall()
    summary = summarize(rows, args.label)
    write_json_atomic(out_dir / f"summary-{args.label}.json", summary)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


def cmd_compare(args: argparse.Namespace) -> int:
    def load(directory: str, label: str) -> dict[str, Any]:
        return json.loads((Path(directory) / f"summary-{label}.json").read_text(encoding="utf-8"))

    base, cand = (
        load(args.baseline, args.baseline_label),
        load(args.candidate, args.candidate_label),
    )
    floor = max(0.66, (base["term_fix_rate"] or 0.0) - 0.10)
    checks = [
        (
            "0 validator violations in outputs",
            cand["output_violations"] == 0,
            str(cand["output_violations"]),
        ),
        ("0 unhandled errors", cand["errors"] == 0, str(cand["errors"])),
        (
            "term-fix rate",
            cand["term_fix_rate"] is not None and cand["term_fix_rate"] >= floor,
            f"cand={cand['term_fix_rate']} need>={floor:.3f}",
        ),
        (
            "call p95 <= 8s",
            cand["call_latency_s_p95"] is not None and cand["call_latency_s_p95"] <= P95_LIMIT_S,
            f"cand={cand['call_latency_s_p95']}",
        ),
    ]
    for label, ok, detail in checks:
        print(f"{'PASS' if ok else 'FAIL'}  {label}: {detail}")
    return 0 if all(ok for _, ok, _ in checks) else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = parser.add_subparsers(dest="cmd", required=True)
    run = sub.add_parser("run")
    run.add_argument("--label", required=True)
    run.add_argument("--provider", choices=("groq", "openai"), default="groq")
    run.add_argument("--env-file", default=None)
    run.add_argument("--pairs", default=str(DEFAULT_PAIRS))
    run.add_argument("--reps", type=int, default=3)
    run.add_argument("--out", required=True)
    run.add_argument("--pause-seconds", type=float, default=0.0)
    run.add_argument(
        "--pace-tpm",
        type=int,
        default=None,
        help="tokens/minute pacing (default 8000 for groq, 0 = off)",
    )
    run.set_defaults(func=cmd_run)
    cp = sub.add_parser("compare")
    for name in ("baseline", "baseline-label", "candidate", "candidate-label"):
        cp.add_argument(f"--{name}", required=True)
    cp.set_defaults(func=cmd_compare)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
