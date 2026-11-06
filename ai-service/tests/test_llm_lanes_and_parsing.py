"""Per-provider LLM lanes, nested-budget liveness, defensive parsing, no double OpenAI call."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import httpx
import pytest

import ai_service_pb2 as pb2
from cv_analysis.llm_client import (
    LANE_BATCH,
    LANE_EVAL,
    LANE_LIVE,
    FailureClassification,
    LLMClientError,
    OpenAIChatClient,
    llm_call_budget,
)
from cv_analysis.llm_client.lanes import (
    DEFAULT_BATCH_MAX_CONCURRENT,
    DEFAULT_EVAL_MAX_CONCURRENT,
    lane_registry,
    lane_specs_from_env,
    provider_endpoint_key,
)

OPENAI_URL = "https://api.openai.com/v1"
PROXY_URL = "https://llm-proxy.example.com/v1"
OPENAI_ENDPOINT = provider_endpoint_key(OPENAI_URL)


def _response(status: int = 200, *, json_body=None, text: str | None = None, url: str = OPENAI_URL):
    request = httpx.Request("POST", f"{url}/chat/completions")
    if text is not None:
        return httpx.Response(status, text=text, request=request)
    return httpx.Response(status, json=json_body, request=request)


def _ok(content: str = '{"ok": true}', url: str = OPENAI_URL):
    return _response(json_body={"choices": [{"message": {"content": content}}]}, url=url)


def _drain(semaphore) -> int:
    taken = 0
    while semaphore.acquire(blocking=False):
        taken += 1
    return taken


@pytest.fixture(autouse=True)
def _isolated_state():
    OpenAIChatClient.reset_health_registry()
    lane_registry.configure(lane_specs_from_env())
    yield
    OpenAIChatClient.reset_health_registry()
    lane_registry.configure(lane_specs_from_env())


# ── H7: separate lanes per workload and per provider ────────────────────────


def test_default_lane_sizes(monkeypatch):
    for name in ("LLM_BATCH_MAX_CONCURRENT_CALLS", "LLM_EVAL_MAX_CONCURRENT_CALLS"):
        monkeypatch.delenv(name, raising=False)
    specs = lane_specs_from_env()
    assert specs[LANE_EVAL].max_concurrent == DEFAULT_EVAL_MAX_CONCURRENT == 4
    assert specs[LANE_BATCH].max_concurrent == DEFAULT_BATCH_MAX_CONCURRENT == 4


def test_lane_sizes_come_from_env(monkeypatch):
    monkeypatch.setenv("LLM_EVAL_MAX_CONCURRENT_CALLS", "6")
    monkeypatch.setenv("LLM_BATCH_MAX_CONCURRENT_CALLS", "1")
    specs = lane_specs_from_env()
    assert specs[LANE_EVAL].max_concurrent == 6
    assert specs[LANE_BATCH].max_concurrent == 1


def test_eval_lane_not_blocked_by_saturated_cv_batch_lane():
    """Four parallel CV analyzers holding every batch slot must not queue scoring."""
    client = OpenAIChatClient(api_key="k", model="m", fallback_models=[])
    batch = lane_registry.semaphore(OPENAI_ENDPOINT, LANE_BATCH)
    taken = _drain(batch)
    try:
        with patch.object(client._client, "post", return_value=_ok()) as post:
            with llm_call_budget(5.0, lane=LANE_EVAL):
                assert client.generate_json("sys", "user") == {"ok": True}
        post.assert_called_once()
    finally:
        for _ in range(taken):
            batch.release()


def test_other_endpoint_uses_its_own_lanes():
    """A client on another endpoint never waits on the official API's semaphores."""
    official_live = lane_registry.semaphore(OPENAI_ENDPOINT, LANE_LIVE)
    taken = _drain(official_live)
    client = OpenAIChatClient(
        api_key="sk-primary", model="gpt-4o-mini", base_url=PROXY_URL,
        fallback_models=[],
    )
    try:
        with patch.object(client._client, "post", return_value=_ok(url=PROXY_URL)) as post:
            with llm_call_budget(5.0, lane=LANE_LIVE):
                assert client.generate_json("sys", "user") == {"ok": True}
        post.assert_called_once()
    finally:
        for _ in range(taken):
            official_live.release()


# ── Nested budgets keep the outer caller's liveness and lane ────────────────


def test_nested_budget_inherits_outer_cancellation():
    with llm_call_budget(10.0, lane=LANE_LIVE, is_active=lambda: False):
        with llm_call_budget(5.0) as inner:
            assert inner.cancelled() is True
            assert inner.lane == LANE_LIVE


def test_nested_budget_cancelled_when_either_probe_is_inactive():
    with llm_call_budget(10.0, is_active=lambda: True):
        with llm_call_budget(5.0, is_active=lambda: False) as inner:
            assert inner.cancelled() is True


def test_cancelled_rpc_stops_live_llm_service_before_next_model(monkeypatch):
    """RouteNextTurn under a cancelled gRPC context never calls the provider."""
    from ai_servicer import _rpc_llm_budget
    from interview.application.service import LLMService

    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("INTERVIEW_LLM_API_KEY", raising=False)
    client = OpenAIChatClient(api_key="k", model="m", fallback_models=["m2"])
    service = LLMService(llm_client=client)
    context = MagicMock()
    context.time_remaining.return_value = 20.0
    context.is_active.return_value = False

    with patch.object(client._client, "post") as post:
        with _rpc_llm_budget(context, lane=LANE_LIVE):
            response = service.route_next_turn(
                pb2.RouteNextTurnRequest(
                    session_id="s",
                    language_preference="en",
                    current_question_text="Q?",
                    answer_text="a reasonably long answer about the topic",
                )
            )
    post.assert_not_called()
    assert response.action  # deterministic fallback


# ── Defensive parsing: malformed responses fall through to the next model ──


@pytest.mark.parametrize(
    "bad",
    [
        _response(json_body={"choices": [{"message": {"content": None}}]}),
        _response(json_body={"id": "x"}),
        _response(json_body={"choices": []}),
        _response(json_body={"choices": [{"message": {"content": "[1, 2, 3]"}}]}),
        _response(text="<html>gateway</html>"),
        _response(json_body=["not", "a", "dict"]),
    ],
    ids=["content-none", "no-choices", "empty-choices", "json-list", "non-json", "body-list"],
)
def test_malformed_response_falls_back_to_next_model(bad):
    client = OpenAIChatClient(api_key="k", model="m1", fallback_models=["m2"])
    with patch.object(client._client, "post", side_effect=[bad, _ok('{"v": 2}')]) as post:
        assert client.generate_json("sys", "user") == {"v": 2}
    assert post.call_count == 2


def test_malformed_response_on_last_model_is_parse_error():
    client = OpenAIChatClient(api_key="k", model="m1", fallback_models=[])
    bad = _response(json_body={"choices": [{"message": {"content": None}}]})
    with patch.object(client._client, "post", return_value=bad):
        with pytest.raises(LLMClientError, match="parse") as exc_info:
            client.generate_json("sys", "user")
    assert exc_info.value.classification == FailureClassification.INVALID_RESPONSE


def test_tool_call_without_choices_falls_back():
    client = OpenAIChatClient(api_key="k", model="m1", fallback_models=["m2"])
    tool_ok = _response(json_body={"choices": [{"message": {"tool_calls": [
        {"function": {"name": "clarify", "arguments": '{"spoken_text": "hi"}'}}
    ]}}]})
    with patch.object(client._client, "post", side_effect=[_response(json_body={}), tool_ok]):
        result = client.generate_tool_call("sys", "user", tools=[])
    assert result == {"name": "clarify", "arguments": {"spoken_text": "hi"}}


# ── OpenAI never calls itself a second time ───────────────────────────────


def test_openai_does_not_call_same_endpoint_twice_across_models():
    client = OpenAIChatClient(
        api_key="sk-primary", model="gpt-4o-mini", base_url=OPENAI_URL, fallback_models=[],
    )
    with patch("cv_analysis.llm_client.client.sleep_within_budget"):
        with patch.object(client._client, "post", return_value=_response(401, text="no", url=OPENAI_URL)) as post:
            with pytest.raises(LLMClientError):
                client.generate_json("sys", "user")
    assert post.call_count == 1  # auth failure: no retry, no provider fallback


def test_llm_service_default_client_is_the_openai_client(monkeypatch):
    from interview.application.service import LLMService

    monkeypatch.setenv("OPENAI_API_KEY", "sk-live")
    monkeypatch.delenv("INTERVIEW_LLM_BASE_URL", raising=False)
    service = LLMService()
    try:
        assert not hasattr(service._llm_client, "_openai_api_key")
    finally:
        service.shutdown()
