"""Per-call cost estimate and per-scope usage ledger (llm_client.usage_ledger)."""

from __future__ import annotations

import logging

import pytest

from cv_analysis.llm_client import usage_ledger as ledger
from cv_analysis.llm_client.usage_ledger import (
    estimate_cost_usd,
    llm_usage_scope,
    record_llm_usage,
    reset_usage_totals,
    usage_totals,
)


def _usage(prompt=1000, completion=100, cached=0):
    return {
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "reasoning_tokens": None,
        "cached_tokens": cached,
    }


@pytest.fixture(autouse=True)
def _clean_totals():
    reset_usage_totals()
    yield
    reset_usage_totals()


def test_cost_uses_cached_rate_for_cached_prompt_tokens():
    # gpt-4o-mini: 0.15 in / 0.075 cached / 0.60 out per 1M tokens.
    cost = estimate_cost_usd("gpt-4o-mini", _usage(prompt=1000, completion=100, cached=400))
    expected = (600 * 0.15 + 400 * 0.075 + 100 * 0.60) / 1_000_000
    assert cost == pytest.approx(expected)


def test_dated_snapshot_falls_back_to_family_price():
    assert estimate_cost_usd("gpt-4.1-mini-2025-04-14", _usage()) == pytest.approx(
        estimate_cost_usd("gpt-4.1-mini", _usage())
    )
    # "gpt-4.1-mini" must not be priced as "gpt-4.1" (longest prefix wins).
    assert estimate_cost_usd("gpt-4.1-mini", _usage()) < estimate_cost_usd("gpt-4.1", _usage())


def test_unknown_model_is_unpriced_not_guessed():
    assert estimate_cost_usd("some-local-model", _usage()) is None
    record_llm_usage("some-local-model", _usage(), 10.0)
    assert usage_totals()["some-local-model"]["unpriced_calls"] == 1
    assert usage_totals()["some-local-model"]["cost_usd"] == 0


def test_missing_usage_counts_the_call_with_zero_tokens():
    empty = {"prompt_tokens": None, "completion_tokens": None, "cached_tokens": None}
    assert estimate_cost_usd("gpt-4o-mini", empty) == 0
    record_llm_usage("gpt-4o-mini", empty, 5.0)
    assert usage_totals()["gpt-4o-mini"]["calls"] == 1


def test_scope_logs_one_summary_with_tag_and_session(caplog):
    caplog.set_level(logging.INFO, logger=ledger.__name__)
    with llm_usage_scope("RouteNextTurn", session_id="s-1") as scope:
        record_llm_usage("gpt-4o-mini", _usage(), 100.0)
        record_llm_usage("gpt-4o-mini", _usage(), 50.0)
    assert scope.totals.calls == 2
    summaries = [r.getMessage() for r in caplog.records if r.getMessage().startswith("LLM usage")]
    assert len(summaries) == 1
    assert "tag=RouteNextTurn" in summaries[0]
    assert "session=s-1" in summaries[0]
    assert "calls=2" in summaries[0]


def test_scope_without_calls_logs_nothing(caplog):
    caplog.set_level(logging.INFO, logger=ledger.__name__)
    with llm_usage_scope("Idle"):
        pass
    assert not [r for r in caplog.records if r.getMessage().startswith("LLM usage")]


def test_nested_scope_rolls_up_and_inherits_session():
    with llm_usage_scope("outer", session_id="s-9") as outer:
        record_llm_usage("gpt-4o-mini", _usage(), 1.0)
        with llm_usage_scope("inner") as inner:
            record_llm_usage("gpt-4.1", _usage(), 1.0)
        assert inner.session_id == "s-9"
    assert inner.totals.calls == 1
    assert outer.totals.calls == 2
    assert outer.models == {"gpt-4o-mini", "gpt-4.1"}


def test_price_override_from_env(monkeypatch):
    monkeypatch.setenv("LLM_PRICES_JSON", '{"my-model": [1, 0.5, 2]}')
    prices = ledger._load_prices()
    assert prices["my-model"] == (1.0, 0.5, 2.0)
    assert "gpt-4o-mini" in prices


def test_invalid_price_override_is_ignored(monkeypatch):
    monkeypatch.setenv("LLM_PRICES_JSON", "not json")
    assert ledger._load_prices() == ledger._DEFAULT_PRICES
