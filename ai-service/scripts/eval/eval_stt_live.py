"""Live-STT accuracy / hallucination / latency bench (job 008).

Subcommands:
  run          --label L [--variant V] [--subset dev|full] [--reps N] --fixtures DIR --out DIR
               (needs GPU + whisper model; use scripts/system-tests/run_stt_bench.sh)
  compare      --baseline B --candidate C --out MD     (prints one GATE line per gate)
  check-baseline B --base-commit COMMIT
  corpus-stats [--min-check]
  show         SUMMARY.json
  score-text   --ref TEXT --hyp-file FILE               (WER/CER of a transcript)
  term-groups  --baseline-summary B --baseline-results DIR --candidate-summary C
               --candidate-results DIR --out MD          (ter_cs primed vs held-out, gate Q6)

Everything except ``run`` is stdlib-only and works on the host.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO_ROOT = HERE.parents[2]
DEFAULT_FIXTURES = REPO_ROOT / "fixtures" / "audio"


def _hyp_text(path: Path) -> str:
    """Plain text, or JSON: join final transcript texts found anywhere in it."""
    raw = path.read_text(encoding="utf-8")
    try:
        data = json.loads(raw)
    except ValueError:
        return raw
    finals: list[str] = []
    anytext: list[str] = []

    def walk(node: object) -> None:
        if isinstance(node, dict):
            text = node.get("text") or node.get("transcript")
            if isinstance(text, str):
                anytext.append(text)
                if node.get("isFinal") is True or node.get("is_final") is True or node.get("final") is True:
                    finals.append(text)
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(data)
    return " ".join(finals or anytext)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("run")
    p.add_argument("--label", required=True)
    p.add_argument("--variant", default="head")
    p.add_argument("--subset", default="full", choices=("dev", "full"))
    p.add_argument("--reps", type=int, default=1)
    p.add_argument("--fixtures", default=str(DEFAULT_FIXTURES))
    p.add_argument("--out", default=str(HERE / "out"))
    p.add_argument("--model", default=None)
    p.add_argument("--offline", action="store_true", help="offline-path latency/WER probe (beam 1 vs 5) instead of the live run")

    p = sub.add_parser("compare")
    p.add_argument("--baseline", required=True)
    p.add_argument("--candidate", required=True)
    p.add_argument("--out", default=None)

    p = sub.add_parser("check-baseline")
    p.add_argument("baseline")
    p.add_argument("--base-commit", required=True)
    p.add_argument("--fixtures", default=str(DEFAULT_FIXTURES))

    p = sub.add_parser("corpus-stats")
    p.add_argument("--min-check", action="store_true")
    p.add_argument("--fixtures", default=str(DEFAULT_FIXTURES))

    p = sub.add_parser("show")
    p.add_argument("summary")

    p = sub.add_parser("score-text")
    p.add_argument("--ref", required=True)
    p.add_argument("--hyp-file", required=True)

    p = sub.add_parser("term-groups")
    p.add_argument("--baseline-summary", required=True)
    p.add_argument("--baseline-results", required=True)
    p.add_argument("--candidate-summary", required=True)
    p.add_argument("--candidate-results", required=True)
    p.add_argument("--out", required=True)

    args = ap.parse_args(argv)

    if args.cmd == "run":
        from stt import runner

        return runner.run(args)

    if args.cmd == "term-groups":
        from stt import term_groups

        return term_groups.run(args)

    from stt import corpus, metrics, report

    if args.cmd == "compare":
        base, cand = report.load(args.baseline), report.load(args.candidate)
        md, ok = report.compare_md(base, cand)
        if args.out:
            Path(args.out).write_text(md, encoding="utf-8")
        for line in md.splitlines():
            if line.startswith("GATE "):
                print(line)
        return 0 if ok else 1

    if args.cmd == "check-baseline":
        errs = report.check_baseline(args.baseline, args.base_commit, Path(args.fixtures), REPO_ROOT)
        for e in errs:
            print("CHECK FAIL:", e)
        if not errs:
            print("baseline OK")
        return 1 if errs else 0

    if args.cmd == "corpus-stats":
        fx = Path(args.fixtures)
        stats = corpus.corpus_stats(corpus.load_corpus(), fx)
        problems = corpus.verify_manifest(fx)
        print(json.dumps({**stats, "manifest_problems": problems}, ensure_ascii=False, indent=2))
        if args.min_check:
            errs = corpus.check_min(stats, problems)
            for e in errs:
                print("MIN-CHECK FAIL:", e)
            return 1 if errs else 0
        return 0

    if args.cmd == "show":
        print(report.show(args.summary))
        return 0

    if args.cmd == "score-text":
        hyp = _hyp_text(Path(args.hyp_file))
        e, n = metrics.wer_counts(args.ref, hyp)
        ce, cn = metrics.cer_counts(args.ref, hyp)
        print(json.dumps({"wer": e / n if n else None, "cer": ce / cn if cn else None, "ref_words": n, "hyp": hyp[:300]}, ensure_ascii=False))
        return 0
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
