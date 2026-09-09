"""Cross-question credit evaluation (holistic Evidence Hunter).

Proves the claim: when a candidate supplements an EARLIER question's answer at a
LATER question, the holistic session evaluator credits the concept back to the
question it belongs to — i.e. it reports `status=covered` with
`assigned_question_index` = the owning question and `source_question_index` =
the (different) question where the idea was actually spoken.

This is a LIVE evaluation: it calls the real LLMService.evaluate_session over
hand-built session transcripts where a concept is spoken out of place, then
checks the returned coverage. Metrics come from the real model output — never
copied from the expected labels.

Run:
  PYTHONPATH=/app/src:/app/generated/python \
    python scripts/eval/eval_cross_question.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "src"))

GOLDEN = Path(__file__).resolve().parent / "data" / "cross_question_golden.jsonl"


def load_rows(path: Path = GOLDEN) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def _concept_match(a: str, b: str) -> bool:
    a1 = (a or "").strip().lower()
    b1 = (b or "").strip().lower()
    return bool(a1) and bool(b1) and (a1 in b1 or b1 in a1)


def run(rows: list[dict[str, Any]]) -> int:
    import generated_imports  # noqa: F401  # register pb2 before interview.*
    import ai_service_pb2 as pb2
    from interview.application import LLMService

    service = LLMService()

    total_expected = 0
    credited = 0        # covered AND assigned to the owning (earlier) question
    cross_proven = 0    # AND source != assigned (idea was spoken elsewhere)

    for row in rows:
        turns = [
            pb2.SessionEvaluationTurn(
                question_index=t["question_index"],
                question_id=t.get("question_id", ""),
                question_text=t.get("question_text", ""),
                answer_text=t.get("answer_text", ""),
                expected_concepts=list(t.get("expected_concepts") or []),
            )
            for t in row["turns"]
        ]
        req = pb2.SessionEvaluationRequest(
            session_id=row["id"],
            job_description_text=row.get("job_description", ""),
            turns=turns,
            language_preference=row["language"],
        )
        resp = service.evaluate_session(req, language_preference=row["language"])

        cov = list(resp.coverage or [])
        per = {p.question_index: p for p in (resp.per_question or [])}
        print(f"\n=== {row['id']} ({row['language']}) ===")
        for exp in row["expect"]:
            total_expected += 1
            concept = exp["concept"]
            want_assigned = exp["assigned_question_index"]
            want_source = exp["source_question_index"]
            match = next((c for c in cov if _concept_match(concept, c.concept)), None)
            if match is None:
                print(f"  MISS  {concept!r}: not found in coverage")
                continue
            status = (match.status or "").lower()
            assigned = int(match.assigned_question_index)
            source = int(match.source_question_index)
            is_covered = status == "covered"
            assigned_ok = assigned == want_assigned
            cross_ok = source != assigned and source > 0
            if is_covered and assigned_ok:
                credited += 1
            if is_covered and assigned_ok and cross_ok:
                cross_proven += 1
            verdict = "OK" if (is_covered and assigned_ok and cross_ok) else "CHECK"
            print(
                f"  {verdict:<5} concept={concept!r} status={status} "
                f"assigned={assigned}(want {want_assigned}) "
                f"source={source}(want {want_source}) "
                f"| Q{want_assigned}.score={getattr(per.get(want_assigned), 'score', 'NA')}"
            )
            if match.quote:
                print(f"        quote: {match.quote!r}")

    print("\n== Cross-question credit summary ==")
    print(f"  expected concepts:        {total_expected}")
    print(f"  covered & assigned right: {credited}")
    print(f"  cross-question proven:    {cross_proven}  (source != assigned)")
    rate = cross_proven / total_expected if total_expected else 0.0
    print(f"  cross_credit_rate:        {rate:.3f}")
    # Gate: the whole point is cross-question attribution — require the majority
    # to demonstrate source != assigned (LLM variance tolerated below 100%).
    ok = total_expected > 0 and cross_proven >= (total_expected * 2 + 2) // 3
    print("RESULT:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


def main() -> int:
    rows = load_rows()
    print(f"Loaded {len(rows)} cross-question sessions "
          f"({sum(len(r['expect']) for r in rows)} labeled cross concepts)")
    return run(rows)


if __name__ == "__main__":
    raise SystemExit(main())
