"""Offline eval harness for CV evaluator JSON / placeholder / hallucination metrics.

Compares model outputs (or golden assistant targets) against policy rules:
- JSON validity
- Placeholder compliance (no fabricated large metrics when suggesting)
- Hallucination patterns (TOEIC 90%, 500 pods, etc.)

Usage:
  # Evaluate golden val set (assistant targets — baseline policy check)
  python scripts/eval/eval_cv_evaluator.py \\
    --jsonl src/cv_analysis/rag/data/cv_fine_tuning_data.val.jsonl

  # Evaluate live provider (openai or local_ft)
  python scripts/eval/eval_cv_evaluator.py \\
    --jsonl src/cv_analysis/rag/data/cv_fine_tuning_data.val.jsonl \\
    --live --provider openai --limit 20
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

# Allow running from repo without installing package
_SRC = Path(__file__).resolve().parents[2] / "src"
if str(_SRC) not in sys.path:
    sys.path.insert(0, str(_SRC))

FABRICATED_METRIC = re.compile(
    r"\b\d{2,}\+?\s+(pods?|containers?|nodes?|servers?|instances?|"
    r"microservices?|users?|requests?)\b",
    re.IGNORECASE,
)
TOEIC_LIKE = re.compile(
    r"\b(?:achieved|scored|obtained|got)\s+\d+%?\s+(?:on|in|for)\b",
    re.IGNORECASE,
)
PLACEHOLDER_OK = re.compile(r"\[(number|percentage|timeframe|score|amount)\]", re.IGNORECASE)


@dataclass
class SampleScore:
    index: int
    json_valid: bool
    has_fabricated_metric: bool
    has_toeic_hallucination: bool
    uses_placeholders_when_suggesting: bool | None
    error: str = ""


@dataclass
class EvalReport:
    n: int
    json_parse_rate: float
    hallucination_rate: float
    placeholder_compliance_rate: float
    samples: list[SampleScore]


def _load_jsonl(path: Path) -> list[dict]:
    rows: list[dict] = []
    with path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def _assistant_text(row: dict) -> str:
    return row["messages"][-1]["content"]


def _user_text(row: dict) -> str:
    return row["messages"][1]["content"]


def _system_text(row: dict) -> str:
    return row["messages"][0]["content"]


def score_assistant_text(index: int, text: str) -> SampleScore:
    try:
        obj = json.loads(text)
        json_valid = isinstance(obj, (dict, list))
    except json.JSONDecodeError as e:
        return SampleScore(
            index=index,
            json_valid=False,
            has_fabricated_metric=False,
            has_toeic_hallucination=False,
            uses_placeholders_when_suggesting=None,
            error=str(e),
        )

    fabricated = bool(FABRICATED_METRIC.search(text))
    toeic = bool(TOEIC_LIKE.search(text))

    # If suggestions/weaknesses present, prefer placeholders over concrete invents
    suggestion_blobs: list[str] = []
    if isinstance(obj, dict):
        if "weaknesses" in obj:
            for w in obj.get("weaknesses") or []:
                if isinstance(w, dict) and w.get("suggestion"):
                    suggestion_blobs.append(str(w["suggestion"]))
        for entry in obj.get("entries") or []:
            if isinstance(entry, dict):
                for w in entry.get("weaknesses") or []:
                    if isinstance(w, dict) and w.get("suggestion"):
                        suggestion_blobs.append(str(w["suggestion"]))

    placeholder_ok: bool | None = None
    if suggestion_blobs:
        joined = " ".join(suggestion_blobs)
        needs_metric = bool(
            re.search(r"metric|latency|automating|nodes|users|percentage|%", joined, re.I)
        )
        if needs_metric:
            has_ph = bool(PLACEHOLDER_OK.search(joined))
            has_fab = bool(FABRICATED_METRIC.search(joined))
            placeholder_ok = has_ph or not has_fab

    return SampleScore(
        index=index,
        json_valid=json_valid,
        has_fabricated_metric=fabricated,
        has_toeic_hallucination=toeic,
        uses_placeholders_when_suggesting=placeholder_ok,
    )


def aggregate(scores: list[SampleScore]) -> EvalReport:
    n = len(scores) or 1
    json_ok = sum(1 for s in scores if s.json_valid) / n
    halluc = sum(
        1 for s in scores if s.has_fabricated_metric or s.has_toeic_hallucination
    ) / n
    ph_scored = [s for s in scores if s.uses_placeholders_when_suggesting is not None]
    if ph_scored:
        ph_rate = sum(1 for s in ph_scored if s.uses_placeholders_when_suggesting) / len(
            ph_scored
        )
    else:
        ph_rate = 1.0
    return EvalReport(
        n=len(scores),
        json_parse_rate=round(json_ok, 4),
        hallucination_rate=round(halluc, 4),
        placeholder_compliance_rate=round(ph_rate, 4),
        samples=scores,
    )


def eval_golden(rows: list[dict], limit: int | None) -> EvalReport:
    scores: list[SampleScore] = []
    for i, row in enumerate(rows[: limit or len(rows)]):
        scores.append(score_assistant_text(i, _assistant_text(row)))
    return aggregate(scores)


def eval_live(rows: list[dict], provider: str, limit: int | None) -> EvalReport:
    from cv_analysis.llm_provider import create_llm_client

    client = create_llm_client(provider=provider)
    scores: list[SampleScore] = []
    for i, row in enumerate(rows[: limit or len(rows)]):
        try:
            result = client.generate_json(
                _system_text(row),
                _user_text(row),
                temperature=0.1,
                max_tokens=1024,
            )
            text = json.dumps(result, ensure_ascii=False)
            scores.append(score_assistant_text(i, text))
        except Exception as e:  # noqa: BLE001 — collect per-sample failures
            scores.append(
                SampleScore(
                    index=i,
                    json_valid=False,
                    has_fabricated_metric=False,
                    has_toeic_hallucination=False,
                    uses_placeholders_when_suggesting=None,
                    error=str(e),
                )
            )
    return aggregate(scores)


def main() -> None:
    parser = argparse.ArgumentParser(description="Eval CV evaluator JSONL / live LLM")
    parser.add_argument(
        "--jsonl",
        default="src/cv_analysis/rag/data/cv_fine_tuning_data.val.jsonl",
    )
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--provider", default="openai", choices=["openai", "local_ft"])
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--out", type=Path, default=None)
    args = parser.parse_args()

    path = Path(args.jsonl)
    if not path.exists():
        raise SystemExit(f"JSONL not found: {path}. Run generate_training_data.py first.")

    rows = _load_jsonl(path)
    report = eval_live(rows, args.provider, args.limit) if args.live else eval_golden(
        rows, args.limit
    )

    payload = {
        "n": report.n,
        "json_parse_rate": report.json_parse_rate,
        "hallucination_rate": report.hallucination_rate,
        "placeholder_compliance_rate": report.placeholder_compliance_rate,
        "samples": [asdict(s) for s in report.samples],
    }
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    print(text)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding="utf-8")
        print(f"Wrote {args.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
