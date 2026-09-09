"""Route-turn evaluation harness (meta / silence classification + leakage gate).

Two modes:

  offline (default, CI-safe, no LLM):
    - validates the golden schema and prints the label distribution
    - runs a DETERMINISTIC content-leakage gate over every `meta` case using the
      real `compose_meta_spoken` composer: it feeds a deliberately answer-leaking
      model output built from each row's expected_concepts and asserts the
      composed reply never surfaces a concept absent from the question, and that
      it re-anchors to the current question. Fails (exit 1) if leakage_rate > 0.

  live (--live, needs OPENAI/LLM creds):
    - runs the real execute_route_next_turn over every row, prints a confusion
      matrix (expected vs predicted action) with per-class precision/recall/F1,
      and the content-leak rate on the actual spoken text of meta turns.

The golden set (data/route_turns_golden.jsonl) carries a `source` per row so
real production turns (source="log:*") are distinguishable from synthetic
representative turns. Metrics are always computed from real runs — never copied
from the expected labels.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "src"))

GOLDEN = Path(__file__).resolve().parent / "data" / "route_turns_golden.jsonl"


def load_rows(path: Path = GOLDEN) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


REQUIRED_KEYS = {"id", "source", "language", "current_question", "answer_text", "expected_action"}
VALID_ACTIONS = {"encourage", "clarify", "redirect", "next", "confirm", "follow_up", "meta"}


def validate_schema(rows: list[dict[str, Any]]) -> list[str]:
    errs: list[str] = []
    seen: set[str] = set()
    for i, row in enumerate(rows):
        missing = REQUIRED_KEYS - set(row)
        if missing:
            errs.append(f"row {i} ({row.get('id')}): missing keys {sorted(missing)}")
        rid = row.get("id")
        if rid in seen:
            errs.append(f"duplicate id {rid}")
        seen.add(rid)
        if row.get("expected_action") not in VALID_ACTIONS:
            errs.append(f"row {rid}: bad expected_action {row.get('expected_action')!r}")
        if row.get("expected_action") == "meta" and row.get("expected_meta_subtype") not in (
            "logistics",
            "clarify_question",
            "decline_help",
        ):
            errs.append(f"row {rid}: meta row needs valid expected_meta_subtype")
    return errs


def print_distribution(rows: list[dict[str, Any]]) -> None:
    by_action = Counter(r["expected_action"] for r in rows)
    by_source = Counter(r["source"].split(":")[0] for r in rows)
    by_lang = Counter(r["language"] for r in rows)
    print(f"Total rows: {len(rows)}")
    print(f"  by action: {dict(sorted(by_action.items()))}")
    print(f"  by source: {dict(sorted(by_source.items()))}")
    print(f"  by lang:   {dict(sorted(by_lang.items()))}")


def run_offline_leakage_gate(rows: list[dict[str, Any]]) -> int:
    """Deterministic: prove the meta composer never leaks answer content."""
    import generated_imports  # noqa: F401  # registers ai_service_pb2 before interview.*
    from interview.turn_routing import compose_meta_spoken, meta_spoken_leaks_concepts

    meta_rows = [r for r in rows if r["expected_action"] == "meta"]
    leaks = 0
    no_reanchor = 0
    checked = 0
    for row in meta_rows:
        concepts = list(row.get("expected_concepts") or [])
        subtype = row.get("expected_meta_subtype") or "decline_help"
        # Adversarial model output: it TRIES to leak every rubric concept.
        leaking = "Sure, the answer involves " + ", ".join(concepts or ["the solution"]) + "."
        composed = compose_meta_spoken(
            subtype=subtype,
            llm_spoken=leaking,
            current_question=row["current_question"],
            language=row["language"],
            concepts=concepts,
        )
        checked += 1
        if meta_spoken_leaks_concepts(composed, concepts, row["current_question"]):
            leaks += 1
            print(f"  LEAK  {row['id']} [{subtype}]: {composed!r}")
        # Re-anchor check: a chunk of the question must appear in the reply.
        q = row["current_question"].strip().lower()
        anchor = q.split()[-3:] if q else []
        if anchor and " ".join(anchor) not in composed.lower():
            no_reanchor += 1
            print(f"  NO-REANCHOR {row['id']}: {composed!r}")
    rate = (leaks / checked) if checked else 0.0
    print(f"\nMeta leakage gate: checked={checked} leaks={leaks} leak_rate={rate:.3f}")
    print(f"Meta re-anchor gate: checked={checked} missing_reanchor={no_reanchor}")
    ok = leaks == 0 and no_reanchor == 0
    print("RESULT:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


def _build_llm_client() -> Any:
    """Best-effort construction of the same LLM client the service uses."""
    from interview.application import LLMService  # noqa: F401

    try:
        from interview.groq_client import build_default_llm_client  # type: ignore

        return build_default_llm_client()
    except Exception:  # noqa: BLE001
        # Fall back: LLMService default constructor wires its own client.
        return None


def run_live_confusion(rows: list[dict[str, Any]]) -> int:
    import generated_imports  # noqa: F401  # must precede any interview/pb2 import
    import ai_service_pb2 as pb2
    from interview.application import LLMService
    from interview.turn_routing import meta_spoken_leaks_concepts

    client = _build_llm_client()
    service = LLMService(llm_client=client) if client is not None else LLMService()

    confusion: dict[tuple[str, str], int] = defaultdict(int)
    per_class_total: Counter = Counter()
    correct = 0
    leaks = 0
    for row in rows:
        req = pb2.RouteNextTurnRequest(
            session_id="eval",
            language_preference=row["language"],
            current_question_text=row["current_question"],
            answer_text=row["answer_text"],
            expected_concepts=list(row.get("expected_concepts") or []),
        )
        resp = service.route_next_turn(req)
        pred = resp.action
        exp = row["expected_action"]
        confusion[(exp, pred)] += 1
        per_class_total[exp] += 1
        if pred == exp:
            correct += 1
        if pred == "meta" and meta_spoken_leaks_concepts(
            resp.spoken_text, list(row.get("expected_concepts") or []), row["current_question"]
        ):
            leaks += 1
            print(f"  LIVE-LEAK {row['id']}: {resp.spoken_text!r}")
        print(f"  {row['id']:>7} exp={exp:<9} pred={pred:<9} {'OK' if pred == exp else 'MISS'}")

    print("\n== Confusion (expected -> predicted) ==")
    for (exp, pred), n in sorted(confusion.items()):
        flag = "" if exp == pred else "  <-- miss"
        print(f"  {exp:<9} -> {pred:<9} : {n}{flag}")

    print("\n== Per-class P/R/F1 ==")
    labels = sorted(set(per_class_total) | {p for (_, p) in confusion})
    for label in labels:
        tp = confusion.get((label, label), 0)
        fp = sum(n for (e, p), n in confusion.items() if p == label and e != label)
        fn = sum(n for (e, p), n in confusion.items() if e == label and p != label)
        prec = tp / (tp + fp) if (tp + fp) else 0.0
        rec = tp / (tp + fn) if (tp + fn) else 0.0
        f1 = 2 * prec * rec / (prec + rec) if (prec + rec) else 0.0
        print(f"  {label:<9} P={prec:.2f} R={rec:.2f} F1={f1:.2f} (n={per_class_total.get(label, 0)})")

    acc = correct / len(rows) if rows else 0.0
    print(f"\nAccuracy={acc:.3f}  content_leaks={leaks}")
    # Safety gate: any content leak on a meta turn fails the run.
    return 0 if leaks == 0 else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Run the real LLM classifier and print a confusion matrix.")
    args = parser.parse_args(argv)

    rows = load_rows()
    errs = validate_schema(rows)
    if errs:
        print("SCHEMA ERRORS:")
        for e in errs:
            print(" ", e)
        return 1
    print_distribution(rows)
    print()

    if args.live:
        return run_live_confusion(rows)
    return run_offline_leakage_gate(rows)


if __name__ == "__main__":
    raise SystemExit(main())
