"""Live vs batch LLM lanes, bounded acquires and overall deadline budgets."""

from __future__ import annotations

import time
from unittest.mock import MagicMock, patch

import httpx
import pytest

import cv_analysis.groq_client as groq_module
import cv_analysis.llm_client.budget as budget_module
from cv_analysis.groq_client import (
    LANE_BATCH,
    LANE_LIVE,
    FailureClassification,
    GroqLLMClient,
    GroqLLMClientError,
    llm_call_budget,
)
from cv_analysis.llm_client.lanes import (
    LaneSpec,
    lane_registry,
    lane_specs_from_env,
    provider_endpoint_key,
)

GROQ_ENDPOINT = provider_endpoint_key("https://api.groq.com/openai/v1")


def _ok_response(content: str = '{"ok": true}') -> httpx.Response:
    return httpx.Response(
        200,
        json={"choices": [{"message": {"content": content}}]},
        request=httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions"),
    )


def _error_response(status: int) -> httpx.Response:
    return httpx.Response(
        status,
        json={"error": {"message": "unavailable"}},
        request=httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions"),
    )


@pytest.fixture(autouse=True)
def _reset_health():
    GroqLLMClient.reset_health_registry()
    lane_registry.configure(lane_specs_from_env())
    yield
    GroqLLMClient.reset_health_registry()
    lane_registry.configure(lane_specs_from_env())


def _set_acquire_timeout(lane: str, seconds: float) -> None:
    specs = lane_specs_from_env()
    specs[lane] = LaneSpec(specs[lane].max_concurrent, seconds)
    lane_registry.configure(specs)


def _client(**kwargs) -> GroqLLMClient:
    kwargs.setdefault("fallback_models", [])
    return GroqLLMClient(api_key="k", model="model-a", openai_api_key="", **kwargs)


def _drain(semaphore) -> int:
    taken = 0
    while semaphore.acquire(blocking=False):
        taken += 1
    return taken


def test_live_lane_not_blocked_by_saturated_batch_lane():
    """Kafka CV jobs holding every batch slot must not delay a live turn."""
    client = _client()
    batch = lane_registry.semaphore(GROQ_ENDPOINT, LANE_BATCH)
    taken = _drain(batch)
    try:
        with patch.object(client._client, "post", return_value=_ok_response()) as post:
            started = time.monotonic()
            with llm_call_budget(5.0, lane=LANE_LIVE):
                result = client.generate_json("sys", "user")
        assert result == {"ok": True}
        assert time.monotonic() - started < 1.0
        post.assert_called_once()
    finally:
        for _ in range(taken):
            batch.release()


def test_saturated_lane_fails_fast_instead_of_blocking():
    _set_acquire_timeout(LANE_BATCH, 0.1)
    client = _client()
    batch = lane_registry.semaphore(GROQ_ENDPOINT, LANE_BATCH)
    taken = _drain(batch)
    try:
        with patch.object(client._client, "post") as post:
            started = time.monotonic()
            with pytest.raises(GroqLLMClientError) as exc_info:
                client.generate_json("sys", "user")
        assert exc_info.value.classification == FailureClassification.LANE_SATURATED
        assert time.monotonic() - started < 1.0
        post.assert_not_called()
    finally:
        for _ in range(taken):
            batch.release()


def test_live_lane_acquire_is_bounded_by_budget():
    _set_acquire_timeout(LANE_LIVE, 30.0)
    client = _client()
    live = lane_registry.semaphore(GROQ_ENDPOINT, LANE_LIVE)
    taken = _drain(live)
    try:
        started = time.monotonic()
        with llm_call_budget(1.3, lane=LANE_LIVE):
            with pytest.raises(GroqLLMClientError):
                client.generate_json("sys", "user")
        # Waited at most budget - MIN_ATTEMPT_SECONDS, not 30s.
        assert time.monotonic() - started < 1.0
    finally:
        for _ in range(taken):
            live.release()


def test_fallback_chain_stops_at_overall_deadline(monkeypatch):
    """A slow failing primary must not let the chain overrun the budget."""
    monkeypatch.setattr(budget_module, "MIN_ATTEMPT_SECONDS", 0.5)
    client = _client(fallback_models=["model-b", "model-c"])
    calls: list[dict] = []

    def slow_503(url, json, **kwargs):
        calls.append(kwargs)
        time.sleep(0.4)
        return _error_response(503)

    with patch.object(client._client, "post", side_effect=slow_503):
        with llm_call_budget(0.8, lane=LANE_LIVE):
            with pytest.raises(GroqLLMClientError) as exc_info:
                client.generate_json("sys", "user")

    assert len(calls) == 1  # model-b/model-c never attempted
    assert exc_info.value.classification == FailureClassification.BUDGET_EXHAUSTED
    # The per-request timeout was tightened to the remaining budget.
    assert calls[0]["timeout"].read <= 0.8


def test_cancelled_caller_skips_upstream_call():
    client = _client()
    with patch.object(client._client, "post") as post:
        with llm_call_budget(10.0, lane=LANE_LIVE, is_active=lambda: False):
            with pytest.raises(GroqLLMClientError) as exc_info:
                client.generate_tool_call("sys", "user", tools=[])
    post.assert_not_called()
    assert exc_info.value.classification == FailureClassification.BUDGET_EXHAUSTED


def test_nested_budget_only_tightens():
    with llm_call_budget(1.0) as outer:
        with llm_call_budget(100.0, lane=LANE_LIVE) as inner:
            assert inner.deadline == outer.deadline
            assert inner.lane == LANE_LIVE


def test_rpc_budget_uses_grpc_deadline_and_liveness():
    from ai_servicer import _rpc_llm_budget

    context = MagicMock()
    context.time_remaining.return_value = 2.0
    context.is_active.return_value = True
    with _rpc_llm_budget(context, lane=LANE_LIVE) as budget:
        assert 1.5 < budget.remaining() <= 1.75
        assert budget.lane == LANE_LIVE
        assert budget.cancelled() is False
        context.is_active.return_value = False
        assert budget.cancelled() is True


def test_llm_service_live_calls_use_short_live_budget(monkeypatch):
    """Groq-backed LLMService no longer gives live turns the 180s summary timeout."""
    from interview.application.service import LLMService

    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("INTERVIEW_LLM_API_KEY", raising=False)
    monkeypatch.setenv("INTERVIEW_LLM_TIMEOUT", "7")
    seen: list = []

    class FakeClient:
        def generate_tool_call(self, **_kwargs):
            seen.append(groq_module.current_llm_budget())
            raise GroqLLMClientError("boom")

    service = LLMService(llm_client=FakeClient())
    assert service.live_timeout == 7.0
    import ai_service_pb2 as pb2

    response = service.route_next_turn(
        pb2.RouteNextTurnRequest(
            session_id="s",
            language_preference="en",
            current_question_text="Q?",
            answer_text="an answer that is long enough to route",
        )
    )
    assert response.action  # deterministic fallback, no exception
    assert seen and seen[0].lane == LANE_LIVE
    assert 0 < seen[0].remaining() <= 7.0
