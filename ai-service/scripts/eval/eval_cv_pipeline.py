"""CV-pipeline quality harness (job 003-openai-only-llm).

  run      run surfaces S1-S5 over the synthetic fixture pairs with a provider, N reps
  report   summarize a label, check gate G0 (valid baseline) and report run-to-run noise
  compare  gate G1-G10 of a candidate label against the baseline label (exit 0 = pass)

Examples (from ``ai-service``; the API key is read from the env file INSIDE the process
and is never printed or written)::

  python scripts/eval/eval_cv_pipeline.py run --label openai-final --provider openai \
      --env-file D:/ai-interview/.env --reps 3 --out <dir>
  python scripts/eval/eval_cv_pipeline.py report --dir <dir> --label openai-final
  python scripts/eval/eval_cv_pipeline.py compare --baseline <dir> --baseline-label <baseline-label> \
      --candidate <dir2> --candidate-label openai-final --report <dir2>/compare.md
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

_AI_SERVICE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_AI_SERVICE / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from cvq import compare as cmp  # noqa: E402
from cvq import fixtures, summary  # noqa: E402
from cvq.envutil import has_env, load_env_file  # noqa: E402
from cvq.runner import (  # noqa: E402
    SURFACES,
    build_client,
    prepare_env,
    run_all,
    write_json_atomic,
    write_manifest,
)


def _surfaces(arg: str | None) -> list[str]:
    if not arg:
        return list(SURFACES)
    wanted = [s.strip().upper() for s in arg.split(",") if s.strip()]
    bad = [s for s in wanted if s not in SURFACES]
    if bad:
        raise SystemExit(f"unknown surface(s) {bad}; choose from {list(SURFACES)}")
    return wanted


def cmd_run(args: argparse.Namespace) -> int:
    pairs_path = Path(args.pairs)
    pairs = fixtures.load_pairs(pairs_path)
    problems = fixtures.validate_pairs(pairs)
    if problems:
        print("FIXTURE INVALID:\n  " + "\n  ".join(problems))
        return 2
    if args.only_pair:
        wanted = {x.strip() for x in args.only_pair.split(",")}
        pairs = [p for p in pairs if p["id"] in wanted]
    loaded = load_env_file(args.env_file)
    key_var = "OPENAI_API_KEY" if args.provider == "openai" else "CLAUDE_API_KEY"
    if args.provider == "anthropic" and not has_env(key_var):
        key_var = "ANTHROPIC_API_KEY"
    if not has_env(key_var):
        print(f"{key_var} is not set (checked environment and --env-file)")
        return 2
    relevant = ("OPENAI_", "CLAUDE_", "ANTHROPIC_", "LLM_", "INTERVIEW_LLM_", "RICH_MEDIA_", "CV_ANALYSIS_")
    present = [
        n for n in loaded if n.startswith(relevant)
    ]  # names only; unrelated vars are not listed
    prepare_env(args.provider, args.heavy_model, args.fast_model)
    from cv_analysis.llm_client import model_health_registry

    model_health_registry.reset()
    client = build_client(args.provider, args.heavy_model, args.fast_model)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    write_manifest(
        out_dir,
        label=args.label,
        provider=args.provider,
        pairs_path=pairs_path,
        args={k: v for k, v in vars(args).items() if k not in ("env_file", "func")},
        env_names=sorted(set(present)),
        client=client,
    )
    print(
        f"run label={args.label} provider={args.provider} pairs={len(pairs)} reps={args.reps} "
        f"surfaces={_surfaces(args.surface)} (key present: {has_env(key_var)})"
    )
    code = run_all(
        client=client,
        pairs=pairs,
        out_dir=out_dir,
        label=args.label,
        reps=args.reps,
        surfaces=_surfaces(args.surface),
        max_usd=args.max_usd,
        resume=args.resume,
        only_failed=args.only_failed,
        pause=args.pause_seconds,
        running_loop=args.running_loop,
        pace_tpm=args.pace_tpm
        if args.pace_tpm is not None
        else 0,
    )
    close = getattr(client, "close", None)
    if callable(close):
        close()
    return code


def cmd_report(args: argparse.Namespace) -> int:
    rows = summary.load_label_rows(args.dir, args.label)
    if not rows:
        print(f"no run records for label {args.label!r} in {args.dir}")
        return 2
    s = summary.summarize(rows, args.label)
    noise = summary.noise_report(rows)
    fails = summary.check_g0(rows, s)
    text = summary.to_markdown(s, noise, fails)
    print(text)
    out_dir = Path(args.dir)
    write_json_atomic(
        out_dir / f"summary-{args.label}.json", {"summary": s, "noise": noise, "g0_failures": fails}
    )
    (out_dir / f"summary-{args.label}.md").write_text(text, encoding="utf-8", newline="\n")
    return 0 if not fails else 1


def cmd_compare(args: argparse.Namespace) -> int:
    base = summary.load_label_rows(args.baseline, args.baseline_label)
    cand = summary.load_label_rows(args.candidate, args.candidate_label)
    if not base or not cand:
        print(f"missing records: baseline={len(base)} candidate={len(cand)}")
        return 2
    gates = cmp.compare_rows(base, cand, args.baseline_label, args.candidate_label)
    text = cmp.to_markdown(gates, args.baseline_label, args.candidate_label)
    print(text)
    if args.report:
        Path(args.report).write_text(text, encoding="utf-8", newline="\n")
    return cmp.exit_code(gates)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = parser.add_subparsers(dest="cmd", required=True)
    run = sub.add_parser("run", help="run the surfaces and record results")
    run.add_argument("--label", required=True)
    run.add_argument("--provider", choices=("openai", "anthropic"), required=True)
    run.add_argument("--env-file", default=None)
    run.add_argument("--pairs", default=str(fixtures.DEFAULT_PAIRS))
    run.add_argument("--reps", type=int, default=3)
    run.add_argument("--max-usd", type=float, default=5.0)
    run.add_argument("--out", required=True)
    run.add_argument("--heavy-model", default=None)
    run.add_argument("--fast-model", default=None)
    run.add_argument("--surface", default=None, help="comma list, e.g. S1,S3")
    run.add_argument("--only-pair", default=None, help="comma list of pair ids (smoke runs)")
    run.add_argument("--resume", action="store_true")
    run.add_argument(
        "--only-failed", action="store_true", help="with --resume: redo pairs whose surfaces raised"
    )
    run.add_argument("--pause-seconds", type=float, default=0.0)
    run.add_argument(
        "--pace-tpm",
        type=int,
        default=None,
        help="pace calls to this tokens/minute budget (default off)",
    )
    run.add_argument(
        "--running-loop",
        action="store_true",
        help="call the V2 sync wrappers inside a running event loop (the 30s thread path)",
    )
    run.set_defaults(func=cmd_run)
    rep = sub.add_parser("report", help="summary table + G0 + noise")
    rep.add_argument("--dir", required=True)
    rep.add_argument("--label", required=True)
    rep.set_defaults(func=cmd_report)
    cp = sub.add_parser("compare", help="gate a candidate against the baseline")
    cp.add_argument("--baseline", required=True)
    cp.add_argument("--baseline-label", required=True)
    cp.add_argument("--candidate", required=True)
    cp.add_argument("--candidate-label", required=True)
    cp.add_argument("--report", default=None)
    cp.set_defaults(func=cmd_compare)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    os.environ.setdefault("PYTHONUTF8", "1")
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
