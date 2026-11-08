"""Unit tests for OpenAIChatClient (no network: httpx.post is patched)."""

from __future__ import annotations

import json
import logging
import sys
import threading
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import cv_analysis.llm_client.client as client_module
from cv_analysis.llm_client import (
    FailureClassification,
    LLMClientError,
    OpenAIChatClient,
    llm_call_budget,
    model_health_registry,
)
from cv_analysis.llm_client.budget import LANE_BATCH, LANE_LIVE
from cv_analysis.llm_client.classification import parse_reset_duration, retry_after_seconds
from cv_analysis.llm_client.lanes import lane_registry, lane_specs_from_env
from cv_analysis.llm_client.request_params import (
    ParamOverrides,
    build_params,
    default_reasoning_effort,
    ensure_json_word,
    is_reasoning_model,
    param_overrides,
)

FAKE_KEY = "sk-test-NOT-A-REAL-KEY"
URL = "https://api.openai.com/v1/chat/completions"


def _ok(content: str = '{"result": "ok"}', usage: dict | None = None) -> httpx.Response:
    body: dict = {"choices": [{"message": {"content": content}}]}
    if usage:
        body["usage"] = usage
    return httpx.Response(200, json=body, request=httpx.Request("POST", URL))


def _err(status: int, body: dict | str | None = None, headers: dict | None = None) -> httpx.Response:
    request = httpx.Request("POST", URL)
    if isinstance(body, dict):
        return httpx.Response(status, json=body, headers=headers, request=request)
    return httpx.Response(status, text=body or "err", headers=headers, request=request)


def _raising(responses: list[httpx.Response]):
    """post() double: raises HTTPStatusError for >=400 like raise_for_status, records bodies."""
    calls: list[dict] = []
    queue = list(responses)

    def post(url: str, json: dict, **kwargs):  # noqa: A002
        calls.append(json)
        response = queue.pop(0) if len(queue) > 1 else queue[0]
        if response.status_code >= 400:
            raise httpx.HTTPStatusError(str(response.status_code), request=response.request, response=response)
        return response

    post.calls = calls  # type: ignore[attr-defined]
    return post


def _client(**kwargs) -> OpenAIChatClient:
    kwargs.setdefault("api_key", FAKE_KEY)
    kwargs.setdefault("model", "gpt-4.1")
    kwargs.setdefault("fallback_models", [])
    return OpenAIChatClient(**kwargs)


@pytest.fixture(autouse=True)
def _isolated(monkeypatch):
    model_health_registry.reset()
    param_overrides.reset()
    lane_registry.configure(lane_specs_from_env())
    monkeypatch.setattr(client_module, "sleep_within_budget", lambda _s: None)
    for name in ("OPENAI_API_KEY", "OPENAI_BASE_URL", "LLM_HEAVY_MODEL", "LLM_FAST_MODEL",
                 "LLM_HEAVY_FALLBACK_MODELS", "LLM_REASONING_EFFORT"):
        monkeypatch.delenv(name, raising=False)
    yield
    model_health_registry.reset()
    param_overrides.reset()
    lane_registry.configure(lane_specs_from_env())


# -- init / settings -------------------------------------------------------------


class TestInit:
    def test_defaults_come_from_settings(self) -> None:
        client = OpenAIChatClient(api_key="k")
        assert client._model == "gpt-4.1"
        assert client._base_url == "https://api.openai.com/v1"
        assert client._fallback_models == ["gpt-4.1-mini", "gpt-4o-mini"]
        assert client.fast_model == "gpt-4.1-mini"

    def test_env_overrides(self, monkeypatch) -> None:
        monkeypatch.setenv("OPENAI_API_KEY", "  env-key ")
        monkeypatch.setenv("OPENAI_BASE_URL", "https://proxy.example.com/v1/")
        monkeypatch.setenv("LLM_HEAVY_MODEL", "gpt-5.1")
        monkeypatch.setenv("LLM_FAST_MODEL", "gpt-5-nano")
        monkeypatch.setenv("LLM_HEAVY_FALLBACK_MODELS", "a, b")
        client = OpenAIChatClient()
        assert client._api_key == "env-key"
        assert client._base_url == "https://proxy.example.com/v1"
        assert (client._model, client.fast_model, client._fallback_models) == ("gpt-5.1", "gpt-5-nano", ["a", "b"])

    def test_key_not_required_to_start_sk_prefix(self) -> None:
        assert OpenAIChatClient(api_key="sk-proj-abc")._api_key == "sk-proj-abc"
        assert OpenAIChatClient(api_key="custom-proxy-token")._api_key == "custom-proxy-token"

    def test_describe_has_no_key(self) -> None:
        info = _client(fallback_models=["x"]).describe()
        assert info == {"provider": "openai", "base_url": "https://api.openai.com/v1",
                        "models": ["gpt-4.1", "x"], "has_key": True, "fallback": None}
        assert FAKE_KEY not in json.dumps(info)


class TestBuildModelChain:
    def test_primary_first_and_dedup(self) -> None:
        client = _client(model="a", fallback_models=["a", "b", "c"])
        assert client._build_model_chain() == ["a", "b", "c"]
        assert client._build_model_chain(primary_override="z") == ["z", "a", "b", "c"]

    def test_empty_fallbacks(self) -> None:
        assert _client(model="solo")._build_model_chain() == ["solo"]


class TestParseJsonContent:
    def test_valid_prose_wrapped_and_invalid(self) -> None:
        client = _client()
        assert client._parse_json_content('{"s": 1}', "m") == {"s": 1}
        assert client._parse_json_content('here: {"s": 2} end', "m") == {"s": 2}
        with pytest.raises(LLMClientError, match="Failed to parse JSON"):
            client._parse_json_content("nope", "m")


# -- request params per model ----------------------------------------------------


@pytest.mark.parametrize(
    ("model", "reasoning", "effort", "has_temp"),
    [
        ("gpt-4.1", False, None, True),
        ("gpt-4.1-mini", False, None, True),
        ("gpt-4o-mini", False, None, True),
        ("gpt-4o", False, None, True),
        ("gpt-5-chat-latest", False, None, True),
        ("gpt-5", True, "minimal", False),
        ("gpt-5-mini", True, "minimal", False),
        ("gpt-5-nano-2025-08-07", True, "minimal", False),
        ("gpt-5.1", True, "none", False),
        ("gpt-5.5", True, "none", False),
        ("o3-mini", True, None, False),
        ("totally-new-model", False, None, True),
    ],
)
def test_params_by_model_family(model, reasoning, effort, has_temp) -> None:
    assert is_reasoning_model(model) is reasoning
    assert default_reasoning_effort(model) == effort
    params = build_params(model, temperature=0.3, max_tokens=1000)
    assert ("temperature" in params) is has_temp
    assert "max_tokens" not in params
    assert params.get("reasoning_effort") == effort
    if effort in ("minimal", "none") or not reasoning:
        assert params["max_completion_tokens"] == 1000
    else:  # o-family sends no effort: leave reasoning headroom
        assert params["max_completion_tokens"] == 1000 + 2048


def test_forced_effort_adds_headroom_only_when_not_minimal() -> None:
    high = build_params("gpt-5-mini", temperature=0.3, max_tokens=500, reasoning_effort="high")
    assert high["reasoning_effort"] == "high" and high["max_completion_tokens"] == 500 + 2048
    low = build_params("gpt-5-mini", temperature=0.3, max_tokens=500, reasoning_effort="minimal")
    assert low["max_completion_tokens"] == 500
    plain = build_params("gpt-4.1", temperature=0.3, max_tokens=500, reasoning_effort="high")
    assert "reasoning_effort" not in plain and plain["temperature"] == 0.3


def test_ensure_json_word() -> None:
    assert ensure_json_word("sys", "user").endswith("Respond with a JSON object.")
    assert ensure_json_word("Return JSON", "u") == "Return JSON"
    assert ensure_json_word("s", "give me json") == "s"


def test_generate_json_sends_expected_payload() -> None:
    client = _client()
    post = _raising([_ok()])
    with patch.object(client._client, "post", side_effect=post):
        client.generate_json("plain system", "plain user", temperature=0.4, max_tokens=321)
    body = post.calls[0]
    assert body["model"] == "gpt-4.1" and body["temperature"] == 0.4
    assert body["max_completion_tokens"] == 321 and "max_tokens" not in body
    assert body["response_format"] == {"type": "json_object"}
    assert "json" in body["messages"][0]["content"].lower()


def test_tool_call_same_params() -> None:
    client = _client(model="gpt-5-mini")
    tool = _ok()
    tool = httpx.Response(200, request=tool.request, json={"choices": [{"message": {"tool_calls": [
        {"function": {"name": "act", "arguments": '{"a": 1}'}}]}}]})
    post = _raising([tool])
    with patch.object(client._client, "post", side_effect=post):
        out = client.generate_tool_call("s", "u", tools=[{"type": "function"}], max_tokens=64)
    assert out == {"name": "act", "arguments": {"a": 1}}
    body = post.calls[0]
    assert "temperature" not in body and body["reasoning_effort"] == "minimal"
    assert body["max_completion_tokens"] == 64 and body["tool_choice"] == "required"


# -- adaptation on 400 -----------------------------------------------------------


def _unsupported(param: str, code: str = "unsupported_parameter") -> httpx.Response:
    return _err(400, {"error": {"message": f"Unsupported parameter: '{param}'", "type": "invalid_request_error",
                                "param": param, "code": code}})


def test_400_unsupported_temperature_adapts_and_is_remembered() -> None:
    client = _client(model="future-model")
    post = _raising([_unsupported("temperature", "unsupported_value"), _ok()])
    with patch.object(client._client, "post", side_effect=post):
        assert client.generate_json("s", "json", temperature=0.3) == {"result": "ok"}
    assert "temperature" in post.calls[0] and "temperature" not in post.calls[1]
    assert "temperature" in param_overrides.get("future-model").drop
    # next call: no wasted request
    post2 = _raising([_ok()])
    with patch.object(client._client, "post", side_effect=post2):
        client.generate_json("s", "json")
    assert len(post2.calls) == 1 and "temperature" not in post2.calls[0]


def test_400_max_completion_tokens_switches_to_max_tokens() -> None:
    client = _client(model="legacy-proxy-model")
    post = _raising([_unsupported("max_completion_tokens"), _ok()])
    with patch.object(client._client, "post", side_effect=post):
        client.generate_json("s", "json", max_tokens=77)
    assert post.calls[1]["max_tokens"] == 77 and "max_completion_tokens" not in post.calls[1]


def test_param_adaptation_limited_to_two_and_other_400_is_client_error() -> None:
    client = _client(model="m")
    post = _raising([_unsupported("temperature"), _unsupported("max_completion_tokens"),
                     _unsupported("reasoning_effort"), _ok()])
    with patch.object(client._client, "post", side_effect=post):
        with pytest.raises(LLMClientError) as exc_info:
            client.generate_json("s", "json")
    assert len(post.calls) == 3  # first + 2 adaptations
    assert exc_info.value.classification == FailureClassification.CLIENT_ERROR

    other = _client(model="m2")
    post = _raising([_err(400, {"error": {"code": "invalid_value", "param": "top_p", "message": "bad"}})])
    with patch.object(other._client, "post", side_effect=post):
        with pytest.raises(LLMClientError) as exc_info:
            other.generate_json("s", "json")
    assert len(post.calls) == 1 and exc_info.value.classification == FailureClassification.CLIENT_ERROR


def test_same_unsupported_param_twice_is_not_a_loop() -> None:
    client = _client(model="m")
    post = _raising([_unsupported("temperature")])  # forever
    with patch.object(client._client, "post", side_effect=post):
        with pytest.raises(LLMClientError):
            client.generate_json("s", "json")
    assert len(post.calls) == 2


def test_param_overrides_thread_safety() -> None:
    registry = ParamOverrides()
    params = ["temperature", "reasoning_effort"]
    changed: list[bool] = []
    errors: list[BaseException] = []

    def worker(i: int) -> None:
        try:
            for n in range(200):
                changed.append(registry.record_unsupported(f"m{n % 5}", params[(i + n) % 2]))
                registry.get(f"m{n % 5}")
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(16)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    for n in range(5):
        view = registry.get(f"m{n}")
        assert view.drop == {"temperature", "reasoning_effort"}
    # each distinct (model, param) is recorded as a change exactly once
    assert sum(1 for c in changed if c) == 5 * 2
    registry.reset()
    assert registry.get("m0").drop == frozenset()


# -- json word -------------------------------------------------------------------


def test_json_word_added_when_missing_but_not_for_tool_calls() -> None:
    client = _client()
    post = _raising([_ok()])
    with patch.object(client._client, "post", side_effect=post):
        client.generate_json("Describe the CV.", "Here is text.")
    assert "JSON" in post.calls[0]["messages"][0]["content"]


def test_no_json_format_leaves_prompt_untouched() -> None:
    client = _client(use_json_response_format=False)
    post = _raising([_ok()])
    with patch.object(client._client, "post", side_effect=post):
        client.generate_json("Describe.", "Text")
    assert post.calls[0]["messages"][0]["content"] == "Describe."
    assert "response_format" not in post.calls[0]


# -- chain / classification ------------------------------------------------------


class TestChain:
    def test_fallback_on_429_rate_limit(self) -> None:
        client = _client(model="primary", fallback_models=["fb"])
        post = _raising([_err(429, {"error": {"code": "rate_limit_exceeded"}}), _ok()])
        with patch.object(client._client, "post", side_effect=post):
            assert client.generate_json("s", "u") == {"result": "ok"}
        assert [c["model"] for c in post.calls] == ["primary", "fb"]

    def test_all_models_429_raises_rate_limit_without_extra_endpoint_call(self) -> None:
        client = _client(model="a", fallback_models=["b"])
        post = _raising([_err(429, {"error": {"code": "rate_limit_exceeded"}})])
        with patch.object(client._client, "post", side_effect=post):
            with pytest.raises(LLMClientError, match="All models unavailable") as exc_info:
                client.generate_json("s", "u")
        assert exc_info.value.classification == FailureClassification.RATE_LIMIT_EXHAUSTED
        assert len(post.calls) == 2  # one per model; no hidden second call to the same endpoint

    def test_insufficient_quota_stops_immediately_without_cooldown(self) -> None:
        client = _client(model="a", fallback_models=["b", "c"])
        body = {"error": {"code": "insufficient_quota", "type": "insufficient_quota", "message": "billing"}}
        post = _raising([_err(429, body)])
        with patch.object(client._client, "post", side_effect=post):
            with pytest.raises(LLMClientError) as exc_info:
                client.generate_json("s", "u")
        assert exc_info.value.classification == FailureClassification.QUOTA_EXHAUSTED
        assert exc_info.value.status_code == 429
        assert len(post.calls) == 1
        assert model_health_registry.is_in_cooldown("a") == (False, 0.0)

    def test_429_header_sets_cooldown_from_reset_tokens(self) -> None:
        client = _client(model="a")
        resp = _err(429, {"error": {"code": "rate_limit_exceeded"}},
                    headers={"x-ratelimit-reset-tokens": "6m0s"})
        with patch.object(client._client, "post", side_effect=_raising([resp])):
            with pytest.raises(LLMClientError):
                client.generate_json("s", "u")
        cooling, remaining = model_health_registry.is_in_cooldown("a")
        assert cooling and 55 < remaining <= 60  # clamped to 60s

    def test_short_retry_after_retries_same_model_once(self) -> None:
        client = _client(model="a")
        post = _raising([_err(429, {"error": {"code": "rate_limit_exceeded"}}, {"retry-after-ms": "300"}), _ok()])
        with patch.object(client._client, "post", side_effect=post):
            assert client.generate_json("s", "u") == {"result": "ok"}
        assert [c["model"] for c in post.calls] == ["a", "a"]

    def test_404_model_not_found_marks_unavailable_only_with_code(self) -> None:
        client = _client(model="gone", fallback_models=["fb"])
        post = _raising([_err(404, {"error": {"code": "model_not_found"}}), _ok()])
        with patch.object(client._client, "post", side_effect=post):
            assert client.generate_json("s", "u") == {"result": "ok"}
        assert not model_health_registry.is_available("gone")

        bare = _client(model="bare", fallback_models=["fb"])
        post = _raising([_err(404, "Not Found"), _ok()])
        with patch.object(bare._client, "post", side_effect=post):
            bare.generate_json("s", "u")
        assert model_health_registry.is_available("bare")

    def test_param_400_never_marks_model_unavailable(self) -> None:
        client = _client(model="m")
        with patch.object(client._client, "post", side_effect=_raising([_err(400, {"error": {"code": "x"}})])):
            with pytest.raises(LLMClientError):
                client.generate_json("s", "u")
        assert model_health_registry.is_available("m")

    def test_context_length_exceeded_not_retried(self, caplog) -> None:
        client = _client(model="a", fallback_models=["b"])
        post = _raising([_err(400, {"error": {"code": "context_length_exceeded", "message": "too long"}})])
        with caplog.at_level(logging.ERROR):
            with patch.object(client._client, "post", side_effect=post):
                with pytest.raises(LLMClientError) as exc_info:
                    client.generate_json("s", "u" * 50)
        assert exc_info.value.classification == FailureClassification.CLIENT_ERROR
        assert len(post.calls) == 1
        assert any("prompt_chars=" in r.getMessage() for r in caplog.records)

    def test_401_stops_chain(self) -> None:
        client = _client(model="a", fallback_models=["b"])
        post = _raising([_err(401, {"error": {"code": "invalid_api_key"}})])
        with patch.object(client._client, "post", side_effect=post):
            with pytest.raises(LLMClientError) as exc_info:
                client.generate_json("s", "u")
        assert exc_info.value.classification == FailureClassification.AUTH_ERROR
        assert exc_info.value.status_code == 401 and len(post.calls) == 1

    def test_no_models_left_raises_model_unavailable(self) -> None:
        client = _client(model="a")
        client.mark_model_unavailable("a")
        with pytest.raises(LLMClientError) as exc_info:
            client.generate_json("s", "u")
        assert exc_info.value.classification == FailureClassification.MODEL_UNAVAILABLE

    def test_invalid_json_moves_to_next_model(self) -> None:
        client = _client(model="a", fallback_models=["b"])
        with patch.object(client._client, "post", side_effect=_raising([_ok("not json"), _ok()])) as post:
            assert client.generate_json("s", "u") == {"result": "ok"}
        assert post.call_count == 2


class TestRetrySameModel:
    def test_5xx_retried_once_then_next_model(self) -> None:
        client = _client(model="a", fallback_models=["b"])
        post = _raising([_err(503), _err(503), _ok()])
        with patch.object(client._client, "post", side_effect=post):
            assert client.generate_json("s", "u") == {"result": "ok"}
        assert [c["model"] for c in post.calls] == ["a", "a", "b"]

    def test_5xx_final_error_is_transient(self) -> None:
        client = _client(model="a")
        post = _raising([_err(500)])
        with patch.object(client._client, "post", side_effect=post):
            with pytest.raises(LLMClientError, match="OpenAI API error: 500") as exc_info:
                client.generate_json("s", "u")
        assert exc_info.value.classification == FailureClassification.TRANSIENT_INFRA_ERROR
        assert len(post.calls) == 2

    def test_transport_error_retried_once(self) -> None:
        client = _client(model="a")
        calls = []

        def post(url, json, **kwargs):  # noqa: A002
            calls.append(1)
            if len(calls) == 1:
                raise httpx.ConnectError("refused")
            return _ok()

        with patch.object(client._client, "post", side_effect=post):
            assert client.generate_json("s", "u") == {"result": "ok"}
        assert len(calls) == 2

    def test_timeout_and_connection_messages(self) -> None:
        client = _client(model="a")
        with patch.object(client._client, "post", side_effect=httpx.ReadTimeout("timed out")):
            with pytest.raises(LLMClientError, match="OpenAI API timeout"):
                client.generate_json("s", "u")
        with patch.object(client._client, "post", side_effect=httpx.ConnectError("refused")):
            with pytest.raises(LLMClientError, match="connection failed"):
                client.generate_json("s", "u")

    def test_live_lane_does_not_retry_under_four_seconds(self) -> None:
        client = _client(model="a")
        post = _raising([_err(503)])
        with patch.object(client._client, "post", side_effect=post):
            with llm_call_budget(3.5, lane=LANE_LIVE):
                with pytest.raises(LLMClientError):
                    client.generate_json("s", "u")
        assert len(post.calls) == 1

    def test_live_lane_retries_with_enough_budget(self) -> None:
        client = _client(model="a")
        post = _raising([_err(503), _ok()])
        with patch.object(client._client, "post", side_effect=post):
            with llm_call_budget(12.0, lane=LANE_LIVE):
                assert client.generate_json("s", "u") == {"result": "ok"}
        assert len(post.calls) == 2

    def test_batch_budget_checks_backoff_plus_two_attempts(self, monkeypatch) -> None:
        import cv_analysis.llm_client.budget as budget_module

        monkeypatch.setattr(budget_module, "MIN_ATTEMPT_SECONDS", 1.0)
        monkeypatch.setattr(client_module.random, "uniform", lambda lo, hi: hi)  # backoff 1.5
        client = _client(model="a")
        post = _raising([_err(503), _ok()])
        with patch.object(client._client, "post", side_effect=post):
            with llm_call_budget(3.4, lane=LANE_BATCH):  # needs 1.5 + 2*1.0 = 3.5
                with pytest.raises(LLMClientError):
                    client.generate_json("s", "u")
        assert len(post.calls) == 1


# -- durations / headers ---------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("1.5s", 1.5), ("20ms", 0.02), ("6m0s", 360.0), ("1h2m3.5s", 3723.5), ("20", 20.0),
     ("", None), (None, None), ("soon", None), ("5x", None), ("m5", None)],
)
def test_parse_reset_duration(raw, expected) -> None:
    assert parse_reset_duration(raw) == pytest.approx(expected) if expected is not None else parse_reset_duration(raw) is None


def test_retry_after_takes_the_longest_header() -> None:
    resp = _err(429, "x", headers={"retry-after": "2", "retry-after-ms": "500",
                                   "x-ratelimit-reset-requests": "20ms", "x-ratelimit-reset-tokens": "4.5s"})
    assert retry_after_seconds(resp) == pytest.approx(4.5)
    assert retry_after_seconds(_err(429, "x", headers={"retry-after": "junk"})) is None
    assert retry_after_seconds(_err(429, "x")) is None


# -- usage log / key never leaks -------------------------------------------------


def test_success_log_has_usage_and_no_prompt(caplog) -> None:
    client = _client()
    usage = {"prompt_tokens": 11, "completion_tokens": 7, "completion_tokens_details": {"reasoning_tokens": 3}}
    with caplog.at_level(logging.INFO, logger="cv_analysis.llm_client.client"):
        with patch.object(client._client, "post", side_effect=_raising([_ok(usage=usage)])):
            client.generate_json("SECRET-SYSTEM-PROMPT", "SECRET-USER-PROMPT")
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert "provider=openai model=gpt-4.1" in text
    assert "prompt_tokens=11 completion_tokens=7 reasoning_tokens=3" in text
    assert "SECRET" not in text


def test_key_never_leaks(caplog) -> None:
    caplog.set_level(logging.DEBUG)
    client = _client(model="a", fallback_models=["b"])
    assert FAKE_KEY not in repr(client) and FAKE_KEY not in str(client.describe())
    bodies = [_err(401, {"error": {"code": "invalid_api_key", "message": "bad key"}}),
              _err(429, {"error": {"code": "insufficient_quota"}}),
              _err(500), _err(400, {"error": {"code": "context_length_exceeded"}})]
    for response in bodies:
        model_health_registry.reset()
        with patch.object(client._client, "post", side_effect=_raising([response])):
            with pytest.raises(LLMClientError) as exc_info:
                client.generate_json("s", "u")
        assert FAKE_KEY not in str(exc_info.value)
        assert FAKE_KEY not in repr(exc_info.value)
    with patch.object(client._client, "post", side_effect=httpx.ConnectError("refused")):
        with pytest.raises(LLMClientError) as exc_info:
            client.generate_json("s", "u")
    assert FAKE_KEY not in str(exc_info.value)
    assert FAKE_KEY not in caplog.text
    assert client._client.headers["Authorization"] == f"Bearer {FAKE_KEY}"  # only place it lives


def test_no_key_warns_without_leaking(caplog) -> None:
    with caplog.at_level(logging.WARNING):
        client = OpenAIChatClient(api_key="")
    assert "OPENAI_API_KEY" in caplog.text
    assert "Authorization" not in client._client.headers


def test_success_log_reports_prompt_cache_hits(caplog) -> None:
    client = _client()
    usage = {
        "prompt_tokens": 7000,
        "completion_tokens": 40,
        "prompt_tokens_details": {"cached_tokens": 6144},
    }
    with caplog.at_level(logging.INFO, logger="cv_analysis.llm_client.client"):
        with patch.object(client._client, "post", side_effect=_raising([_ok(usage=usage)])):
            client.generate_json("system", "user")
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert "cached_tokens=6144" in text


def test_extract_usage_cached_tokens_absent_is_none() -> None:
    from cv_analysis.llm_client.parsing import extract_usage

    assert extract_usage(_ok(usage={"prompt_tokens": 5}))["cached_tokens"] is None
    assert extract_usage(_ok())["cached_tokens"] is None
    bad = {"prompt_tokens": 5, "prompt_tokens_details": {"cached_tokens": True}}
    assert extract_usage(_ok(usage=bad))["cached_tokens"] is None


def test_success_is_recorded_in_usage_scope_with_cost(caplog) -> None:
    from cv_analysis.llm_client import llm_usage_scope, reset_usage_totals, usage_totals

    reset_usage_totals()
    client = _client()  # primary model gpt-4.1: 2.00 in / 0.50 cached / 8.00 out per 1M
    usage = {
        "prompt_tokens": 1000,
        "completion_tokens": 100,
        "prompt_tokens_details": {"cached_tokens": 500},
    }
    with caplog.at_level(logging.INFO, logger="cv_analysis.llm_client.client"):
        with llm_usage_scope("RouteNextTurn", session_id="s-1") as scope:
            with patch.object(client._client, "post", side_effect=_raising([_ok(usage=usage)])):
                client.generate_json("system", "user")
    expected = (500 * 2.00 + 500 * 0.50 + 100 * 8.00) / 1_000_000
    assert scope.totals.calls == 1
    assert scope.totals.cost_usd == pytest.approx(expected)
    assert usage_totals()["gpt-4.1"]["calls"] == 1
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert f"cost_usd={expected:.6f} tag=RouteNextTurn" in text
    reset_usage_totals()
