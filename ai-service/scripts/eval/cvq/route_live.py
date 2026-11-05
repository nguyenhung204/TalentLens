"""Run ``eval_route_turns.py --live`` with the env file loaded and call latency recorded.

    python scripts/eval/cvq/route_live.py --env-file D:/ai-interview/.env

Prints the normal confusion matrix/accuracy, then the p50/p95 latency and the models that
served the routing calls (spec G9 "interview route p95 no worse than today" and T7).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_EVAL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_EVAL.parent.parent / "src"))
sys.path.insert(0, str(_EVAL))

from cvq import metrics  # noqa: E402
from cvq.envutil import has_env, load_env_file  # noqa: E402
from cvq.recorder import CallRecorder  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", default=None)
    args = parser.parse_args(argv)
    load_env_file(args.env_file)
    print(
        f"keys present: OPENAI_API_KEY={has_env('OPENAI_API_KEY')} GROQ_API_KEY={has_env('GROQ_API_KEY')}"
    )
    import eval_route_turns

    rec = CallRecorder()
    rec.install()
    try:
        code = eval_route_turns.main(["--live"])
    finally:
        rec.uninstall()
    calls, _ = rec.harvest()
    ok = [c for c in calls if c["status"] == 200]
    served: dict[str, int] = {}
    for c in ok:
        served[str(c["model_served"])] = served.get(str(c["model_served"]), 0) + 1
    lat = [c["latency_ms"] for c in calls]
    summary = {
        "calls": len(calls),
        "ok": len(ok),
        "statuses": sorted({str(c["status"]) for c in calls}),
        "hosts": sorted({c["host"] for c in calls}),
        "models_served": served,
        "latency_s_p50": None if not lat else round(metrics.percentile(lat, 50) / 1000, 2),  # type: ignore[operator]
        "latency_s_p95": None if not lat else round(metrics.percentile(lat, 95) / 1000, 2),  # type: ignore[operator]
        "prompt_tokens": sum(c.get("prompt_tokens") or 0 for c in calls),
        "completion_tokens": sum(c.get("completion_tokens") or 0 for c in calls),
    }
    print("\n== Call latency/models (recorded) ==")
    print(json.dumps(summary, indent=2))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
