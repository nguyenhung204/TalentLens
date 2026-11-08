"""Offline tests of the route-turn eval harness (scripts/eval/eval_route_turns.py).

No LLM or network: the live path runs against a fake LLMService that records
synthetic token usage through the real usage ledger.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

_EVAL = Path(__file__).resolve().parent.parent / "scripts" / "eval"
sys.path.insert(0, str(_EVAL))

import eval_route_turns as rt  # noqa: E402
import generated_imports  # noqa: E402,F401  # registers ai_service_pb2
import ai_service_pb2 as pb2  # noqa: E402
from cv_analysis.llm_client import usage_ledger  # noqa: E402


def test_golden_set_is_valid_and_covers_every_action():
    rows = rt.load_rows()
    assert rt.validate_schema(rows) == []
    assert rt.coverage_gaps(rows) == []


def test_offline_gate_passes():
    assert rt.main([]) == 0


def test_request_defaults_follow_up_depth_like_the_workflow():
    row = {
        "language": "en",
        "current_question": "Q?",
        "answer_text": "A.",
        "expected_action": "follow_up",
    }
    req = rt.build_request(pb2, row)
    # 0 would force every follow_up to collapse to `next`.
    assert req.max_follow_up_depth == rt.DEFAULT_MAX_FOLLOW_UP_DEPTH == 3
    assert req.follow_up_depth == 0
    assert req.pending_confirm_topic == ""


def test_request_carries_row_hints():
    row = {
        "language": "vi",
        "current_question": "Q?",
        "answer_text": "Đúng rồi.",
        "expected_action": "follow_up",
        "clarify_count": 1,
        "follow_up_depth": 2,
        "max_follow_up_depth": 2,
        "explored_topics": ["Helm"],
        "pending_confirm_topic": "Helm",
    }
    req = rt.build_request(pb2, row)
    assert (req.clarify_count, req.follow_up_depth, req.max_follow_up_depth) == (1, 2, 2)
    assert list(req.explored_topics) == ["Helm"]
    assert req.pending_confirm_topic == "Helm"


def test_schema_rejects_bad_hint_and_boundary():
    base = {
        "id": "x",
        "source": "synthetic",
        "language": "en",
        "current_question": "Q?",
        "answer_text": "A",
        "expected_action": "clarify",
    }
    assert rt.validate_schema([{**base, "clarify_count": -1}])
    assert rt.validate_schema([{**base, "boundary": "next|redirect"}])  # misses expected
    assert rt.validate_schema([{**base, "boundary": "clarify|nope"}])
    assert rt.validate_schema([{**base, "boundary": "clarify|redirect"}]) == []


def test_lenient_match_uses_boundary_only():
    row = {"expected_action": "clarify", "boundary": "clarify|redirect"}
    assert rt.acceptable(row, "clarify")
    assert rt.acceptable(row, "redirect")
    assert not rt.acceptable(row, "next")
    assert not rt.acceptable({"expected_action": "next"}, "clarify")


def test_estimate_is_priced_for_the_default_interview_model():
    est = rt.estimate_live_cost_usd(10, "gpt-4o-mini")
    assert est is not None and 0 < est < 0.05
    assert rt.estimate_live_cost_usd(10, "unknown-model") is None


class _FakeService:
    """Stands in for LLMService: answers `next`, bills 1M prompt tokens per call."""

    calls = 0

    def __init__(self, *args, **kwargs):
        pass

    def route_next_turn(self, request):
        type(self).calls += 1
        usage_ledger.record_llm_usage(
            "gpt-4o-mini",
            {"prompt_tokens": 1_000_000, "completion_tokens": 0, "cached_tokens": 0},
            1.0,
        )
        return pb2.RouteNextTurnResponse(action="next", spoken_text="Thanks, next one.")


@pytest.fixture
def fake_service(monkeypatch):
    import interview.application as app

    _FakeService.calls = 0
    monkeypatch.setattr(app, "LLMService", _FakeService)
    usage_ledger.reset_usage_totals()
    yield _FakeService
    usage_ledger.reset_usage_totals()


def _rows(n: int, expected: str = "next") -> list[dict]:
    return [
        {
            "id": f"r{i}",
            "source": "synthetic",
            "language": "en",
            "current_question": "Q?",
            "answer_text": "A.",
            "expected_action": expected,
        }
        for i in range(n)
    ]


def test_live_stops_at_spend_cap_and_reports_incomplete(fake_service, capsys):
    # Each fake call costs 0.15 USD (1M prompt tokens of gpt-4o-mini).
    code = rt.run_live_confusion(_rows(5), max_usd=0.30, min_accuracy=None)
    out = capsys.readouterr().out
    assert fake_service.calls == 2
    assert "STOP: spend" in out
    assert "INCOMPLETE" in out
    assert code == 1


def test_live_accuracy_gate(fake_service, capsys):
    assert rt.run_live_confusion(_rows(2), max_usd=10, min_accuracy=0.9) == 0
    assert rt.run_live_confusion(_rows(2, "clarify"), max_usd=10, min_accuracy=0.9) == 1
    assert "GATE FAIL" in capsys.readouterr().out
