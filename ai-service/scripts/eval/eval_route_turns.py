"""Route-turn evaluation harness (all seven route actions + leakage gate).

Two modes:

  offline (default, CI-safe, no LLM):
    - validates the golden schema and prints the label distribution
    - coverage gate: every route action has at least MIN_ROWS_PER_ACTION rows
    - runs a DETERMINISTIC content-leakage gate over every `meta` case using the
      real `compose_meta_spoken` composer: it feeds a deliberately answer-leaking
      model output built from each row's expected_concepts and asserts the
      composed reply never surfaces a concept absent from the question, and that
      it re-anchors to the current question. Fails (exit 1) if leakage_rate > 0.

  live (--live, needs OPENAI/LLM creds, COSTS MONEY):
    - runs the real execute_route_next_turn over every row, prints a confusion
      matrix (expected vs predicted action) with per-class precision/recall/F1,
      and the content-leak rate on the actual spoken text of meta turns.
    - strict accuracy plus a lenient one where a row's `boundary` ("a|b") accepts
      either label; --min-accuracy gates on the strict number.
    - spend guard: prints an estimate first, records the real token cost through
      the llm_client usage ledger and stops before a row once --max-usd is reached.

Optional row fields mirror the workflow-owned read-only hints of
RouteNextTurnRequest: encourage_count, clarify_count, follow_up_depth,
max_follow_up_depth (default 3 = workflow DefaultMaxFollowUpDepth; 0 would make
every follow_up collapse to next), explored_topics, pending_confirm_topic.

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
INT_HINTS = ("encourage_count", "clarify_count", "follow_up_depth", "max_follow_up_depth")
# workflow-service internal/workflow/follow_up_gate.go DefaultMaxFollowUpDepth.
DEFAULT_MAX_FOLLOW_UP_DEPTH = 3
MIN_ROWS_PER_ACTION = 3
# Rough per-row spend for the estimate: system prompt + tools + row context.
EST_PROMPT_TOKENS_PER_ROW = 3500
EST_COMPLETION_TOKENS_PER_ROW = 120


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
        for key in INT_HINTS:
            value = row.get(key, 0)
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                errs.append(f"row {rid}: {key} must be a non-negative int")
        boundary = row.get("boundary")
        if boundary is not None:
            labels = str(boundary).split("|")
            if row.get("expected_action") not in labels or not set(labels) <= VALID_ACTIONS:
                errs.append(
                    f"row {rid}: boundary {boundary!r} must list expected_action + valid actions"
                )
    return errs


def coverage_gaps(rows: list[dict[str, Any]]) -> list[str]:
    counts = Counter(r["expected_action"] for r in rows)
    return [
        f"{action}: {counts.get(action, 0)} < {MIN_ROWS_PER_ACTION}"
        for action in sorted(VALID_ACTIONS)
        if counts.get(action, 0) < MIN_ROWS_PER_ACTION
    ]


def acceptable(row: dict[str, Any], predicted: str) -> bool:
    """Lenient match: the expected label, or any label of the row's boundary."""
    if predicted == row["expected_action"]:
        return True
    return predicted in str(row.get("boundary") or "").split("|")


def build_request(pb2: Any, row: dict[str, Any]) -> Any:
    """RouteNextTurnRequest for one golden row (hints default like the workflow)."""
    return pb2.RouteNextTurnRequest(
        session_id="eval",
        language_preference=row["language"],
        current_question_text=row["current_question"],
        answer_text=row["answer_text"],
        expected_concepts=list(row.get("expected_concepts") or []),
        encourage_count=int(row.get("encourage_count", 0)),
        clarify_count=int(row.get("clarify_count", 0)),
        follow_up_depth=int(row.get("follow_up_depth", 0)),
        max_follow_up_depth=int(row.get("max_follow_up_depth", DEFAULT_MAX_FOLLOW_UP_DEPTH)),
        explored_topics=list(row.get("explored_topics") or []),
        pending_confirm_topic=str(row.get("pending_confirm_topic") or ""),
    )


def estimate_live_cost_usd(n_rows: int, model: str) -> float | None:
    """Upper-ish spend estimate (no prompt-cache discount) for ``n_rows`` routing calls."""
    from cv_analysis.llm_client import estimate_cost_usd

    per_row = estimate_cost_usd(
        model,
        {
            "prompt_tokens": EST_PROMPT_TOKENS_PER_ROW,
            "completion_tokens": EST_COMPLETION_TOKENS_PER_ROW,
            "cached_tokens": 0,
        },
    )
    return None if per_row is None else per_row * n_rows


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
    from interview.turn_routing.response_policy import compose_meta_spoken, meta_spoken_leaks_concepts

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
    """Return None so ``LLMService`` wires its own client exactly as the service does.

    (The old body imported a client-builder module that no longer exists; the ImportError was
    swallowed, so this always returned None anyway.)
    """
    return None


def _print_report(
    confusion: dict[tuple[str, str], int], per_class_total: Counter
) -> None:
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


def run_live_confusion(
    rows: list[dict[str, Any]],
    *,
    max_usd: float,
    min_accuracy: float | None,
) -> int:
    import generated_imports  # noqa: F401  # must precede any interview/pb2 import
    import ai_service_pb2 as pb2
    from cv_analysis.llm_client import llm_usage_scope, load_settings
    from interview.application import LLMService
    from interview.turn_routing.response_policy import meta_spoken_leaks_concepts

    model = load_settings().interview_model
    estimate = estimate_live_cost_usd(len(rows), model)
    est_text = "unpriced model" if estimate is None else f"~{estimate:.4f} USD"
    print(f"Live run: rows={len(rows)} model={model} estimate={est_text} cap={max_usd:.4f} USD")

    client = _build_llm_client()
    service = LLMService(llm_client=client) if client is not None else LLMService()

    confusion: dict[tuple[str, str], int] = defaultdict(int)
    per_class_total: Counter = Counter()
    correct = lenient = leaks = done = 0
    with llm_usage_scope("eval:route_turns", session_id="eval") as usage:
        for row in rows:
            if usage.totals.cost_usd >= max_usd:
                print(f"  STOP: spend {usage.totals.cost_usd:.4f} USD reached cap {max_usd:.4f}")
                break
            resp = service.route_next_turn(build_request(pb2, row))
            done += 1
            pred = resp.action
            exp = row["expected_action"]
            confusion[(exp, pred)] += 1
            per_class_total[exp] += 1
            correct += pred == exp
            lenient += acceptable(row, pred)
            if pred == "meta" and meta_spoken_leaks_concepts(
                resp.spoken_text, list(row.get("expected_concepts") or []), row["current_question"]
            ):
                leaks += 1
                print(f"  LIVE-LEAK {row['id']}: {resp.spoken_text!r}")
            mark = "OK" if pred == exp else ("OK~" if acceptable(row, pred) else "MISS")
            detail = ""
            if pred != exp:
                topic = resp.follow_up.topic if resp.HasField("follow_up") else ""
                detail = f"  reason={resp.reason!r} topic={topic!r}"
            print(f"  {row['id']:>7} exp={exp:<9} pred={pred:<9} {mark}{detail}")

    _print_report(confusion, per_class_total)

    acc = correct / done if done else 0.0
    lenient_acc = lenient / done if done else 0.0
    t = usage.totals
    print(
        f"\nAccuracy={acc:.3f} lenient={lenient_acc:.3f} rows={done}/{len(rows)} "
        f"content_leaks={leaks}"
    )
    print(
        f"Spend: calls={t.calls} prompt_tokens={t.prompt_tokens} cached_tokens={t.cached_tokens} "
        f"completion_tokens={t.completion_tokens} cost_usd={t.cost_usd:.4f}"
    )
    ok = leaks == 0 and done == len(rows)
    if min_accuracy is not None and acc < min_accuracy:
        print(f"GATE FAIL: accuracy {acc:.3f} < {min_accuracy:.3f}")
        ok = False
    if done < len(rows):
        print("INCOMPLETE: spend cap hit before every row ran")
    # Safety gate: any content leak on a meta turn fails the run.
    return 0 if ok else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Run the real LLM classifier and print a confusion matrix.")
    parser.add_argument("--limit", type=int, default=None, help="Live: only the first N rows.")
    parser.add_argument("--only", default=None, help="Live: comma-separated row ids.")
    parser.add_argument("--max-usd", type=float, default=0.05, help="Live: stop once spend reaches this.")
    parser.add_argument(
        "--min-accuracy", type=float, default=None, help="Live: fail below this strict accuracy."
    )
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
        if args.only:
            wanted = {x.strip() for x in args.only.split(",") if x.strip()}
            rows = [r for r in rows if r["id"] in wanted]
        if args.limit is not None:
            rows = rows[: args.limit]
        return run_live_confusion(rows, max_usd=args.max_usd, min_accuracy=args.min_accuracy)

    gaps = coverage_gaps(rows)
    if gaps:
        print(f"COVERAGE GAPS (need >= {MIN_ROWS_PER_ACTION} rows per action):")
        for gap in gaps:
            print(" ", gap)
        return 1
    return run_offline_leakage_gate(rows)


if __name__ == "__main__":
    raise SystemExit(main())
