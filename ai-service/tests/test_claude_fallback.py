"""Claude standby provider (job 003 P7): no network, httpx.MockTransport only."""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import cv_analysis.llm_client.client as client_module
from cv_analysis.llm_client import (
    AnthropicChatClient,
    FailureClassification,
    LLMClientError,
    OpenAIChatClient,
    llm_call_budget,
    model_health_registry,
    param_overrides,
)
from cv_analysis.llm_client import fallback as fallback_module
from cv_analysis.llm_client.anthropic_chat import (
    ClaudeParamOverrides,
    claude_param_overrides,
    classify_anthropic_status,
)
from cv_analysis.llm_client.budget import LANE_BATCH, LANE_LIVE
from cv_analysis.llm_client.lanes import lane_registry, lane_specs_from_env
from cv_analysis.llm_client.settings import load_fallback_settings
from cv_analysis.llm_provider import create_llm_client
from servicer_support.llm_status import grpc_status_for_llm_failure

OPENAI_KEY = "sk-test-NOT-A-REAL-KEY"
CLAUDE_KEY = "sk-ant-test-NOT-A-REAL-KEY"
OPENAI_HOST = "api.openai.com"
CLAUDE_HOST = "api.anthropic.com"


def _claude_ok(text: str = '{"result": "claude"}', **extra) -> httpx.Response:
    body = {
        "content": [{"type": "text", "text": text}],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": 11, "output_tokens": 7},
        **extra,
    }
    return httpx.Response(200, json=body)


def _openai_ok(content: str = '{"result": "openai"}') -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})


def _openai_err(status: int, code: str = "", message: str = "boom") -> httpx.Response:
    return httpx.Response(status, json={"error": {"code": code, "type": code, "message": message}})


def _claude_err(status: int, message: str = "boom", etype: str = "invalid_request_error") -> httpx.Response:
    return httpx.Response(status, json={"type": "error", "error": {"type": etype, "message": message}})


class Router:
    """Routes by host; each side serves a queue (last item repeats)."""

    def __init__(self, openai: list[httpx.Response], claude: list[httpx.Response] | None = None):
        self.queues = {OPENAI_HOST: list(openai), CLAUDE_HOST: list(claude or [])}
        self.requests: dict[str, list[httpx.Request]] = {OPENAI_HOST: [], CLAUDE_HOST: []}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        host = request.url.host
        self.requests[host].append(request)
        queue = self.queues[host]
        if not queue:
            raise AssertionError(f"unexpected call to {host}")
        response = queue.pop(0) if len(queue) > 1 else queue[0]
        return httpx.Response(
            response.status_code, content=response.content, headers=response.headers, request=request
        )

    def count(self, host: str) -> int:
        return len(self.requests[host])

    def body(self, host: str, index: int = -1) -> dict:
        return json.loads(self.requests[host][index].content)


def _build(router: Router, *, with_fallback: bool = True, **kwargs) -> OpenAIChatClient:
    fallback = None
    if with_fallback:
        fallback = AnthropicChatClient(
            api_key=CLAUDE_KEY, heavy_model="claude-haiku-5-5", fast_model="claude-haiku-5-5",
            base_url=f"https://{CLAUDE_HOST}", transport=httpx.MockTransport(router),
        )
    client = OpenAIChatClient(
        api_key=OPENAI_KEY, model="gpt-4.1", fallback_models=kwargs.pop("fallback_models", []),
        fallback_client=fallback, use_fallback=with_fallback, **kwargs,
    )
    client._client = httpx.Client(transport=httpx.MockTransport(router))
    return client


@pytest.fixture(autouse=True)
def _isolated(monkeypatch):
    model_health_registry.reset()
    param_overrides.reset()
    claude_param_overrides.reset()
    lane_registry.configure(lane_specs_from_env())
    monkeypatch.setattr(client_module, "sleep_within_budget", lambda _s: None)
    for name in ("OPENAI_API_KEY", "CLAUDE_API_KEY", "ANTHROPIC_API_KEY", "LLM_FALLBACK_PROVIDER",
                 "LLM_FALLBACK_HEAVY_MODEL", "LLM_FALLBACK_FAST_MODEL", "ANTHROPIC_BASE_URL",
                 "LLM_FALLBACK_EFFORT", "LLM_HEAVY_FALLBACK_MODELS"):
        monkeypatch.delenv(name, raising=False)
    yield
    model_health_registry.reset()
    param_overrides.reset()
    claude_param_overrides.reset()
    lane_registry.configure(lane_specs_from_env())


# -- hand-over decisions ----------------------------------------------------------------

@pytest.mark.parametrize(
    "responses",
    [
        [_openai_err(429, "insufficient_quota")],
        [_openai_err(500)],
        [_openai_err(429, "rate_limit_exceeded")],
        [_openai_ok("not json at all")],
        [_openai_err(401, "invalid_api_key")],
    ],
    ids=["quota", "5xx", "429", "invalid", "auth"],
)
def test_openai_failure_switches_to_claude(responses):
    router = Router(responses, [_claude_ok()])
    result = _build(router).generate_json("sys", "user")
    assert result == {"result": "claude"}
    assert router.count(CLAUDE_HOST) == 1


def test_openai_success_never_touches_claude():
    router = Router([_openai_ok()], [_claude_ok()])
    assert _build(router).generate_json("sys", "user") == {"result": "openai"}
    assert router.count(CLAUDE_HOST) == 0


def test_client_error_is_not_handed_over():
    router = Router([_openai_err(400, "bad_request", "nope")], [_claude_ok()])
    with pytest.raises(LLMClientError) as err:
        _build(router).generate_json("sys", "user")
    assert err.value.classification == FailureClassification.CLIENT_ERROR
    assert router.count(CLAUDE_HOST) == 0


def test_both_fail_raises_openai_classification():
    router = Router([_openai_err(429, "insufficient_quota")], [_claude_err(500, etype="api_error")])
    with pytest.raises(LLMClientError) as err:
        _build(router).generate_json("sys", "user")
    assert err.value.classification == FailureClassification.QUOTA_EXHAUSTED
    assert grpc_status_for_llm_failure(err.value).name == "RESOURCE_EXHAUSTED"
    assert router.count(CLAUDE_HOST) == 1


def test_both_transient_stays_transient():
    router = Router([_openai_err(503)], [_claude_err(529, etype="overloaded_error")])
    with pytest.raises(LLMClientError) as err:
        _build(router).generate_json("sys", "user")
    assert err.value.classification == FailureClassification.TRANSIENT_INFRA_ERROR
    assert grpc_status_for_llm_failure(err.value).name == "UNAVAILABLE"


def test_no_fallback_client_means_no_claude_call():
    router = Router([_openai_err(429, "insufficient_quota")], [_claude_ok()])
    with pytest.raises(LLMClientError):
        _build(router, with_fallback=False).generate_json("sys", "user")
    assert router.count(CLAUDE_HOST) == 0


def test_fast_model_role_selects_fast_fallback_model():
    router = Router([_openai_err(500)], [_claude_ok()])
    fb = AnthropicChatClient(
        api_key=CLAUDE_KEY, heavy_model="claude-sonnet-5-5", fast_model="claude-haiku-5-5",
        base_url=f"https://{CLAUDE_HOST}", transport=httpx.MockTransport(router),
    )
    client = OpenAIChatClient(
        api_key=OPENAI_KEY, model="gpt-4.1", fast_model="gpt-4.1-mini", fallback_models=[],
        fallback_client=fb,
    )
    client._client = httpx.Client(transport=httpx.MockTransport(router))
    client.generate_json("s", "u", model="gpt-4.1-mini")
    assert router.body(CLAUDE_HOST)["model"] == "claude-haiku-5-5"
    router.queues[OPENAI_HOST] = [_openai_err(500)]
    client.generate_json("s", "u")
    assert router.body(CLAUDE_HOST)["model"] == "claude-sonnet-5-5"


# -- Claude request / response shape ----------------------------------------------------

def test_request_shape_and_json_instruction():
    router = Router([_openai_err(500)], [_claude_ok()])
    _build(router).generate_json("be precise", "user text", temperature=0.2, max_tokens=321)
    request = router.requests[CLAUDE_HOST][0]
    assert request.url.path == "/v1/messages"
    assert request.headers["x-api-key"] == CLAUDE_KEY
    assert request.headers["anthropic-version"] == "2023-06-01"
    body = router.body(CLAUDE_HOST)
    assert body["max_tokens"] == 481  # 321 + 50% headroom
    assert body["thinking"] == {"type": "disabled"}  # haiku 5.x
    assert body["system"].startswith("be precise") and "JSON object only" in body["system"]
    assert "top level must be an object" in body["system"]
    assert body["messages"] == [{"role": "user", "content": "user text"}]  # no prefill
    assert "temperature" not in body  # 5.x family refuses sampling parameters
    assert "response_format" not in body


def test_json_in_code_fence_is_parsed():
    router = Router([_openai_err(500)], [_claude_ok('```json\n{"a": 1}\n```')])
    assert _build(router).generate_json("s", "u") == {"a": 1}


def test_truncated_or_refused_claude_answer_is_invalid_response():
    router = Router([_openai_err(500)], [_claude_ok(stop_reason="max_tokens")])
    with pytest.raises(LLMClientError) as err:
        _build(router).generate_json("s", "u")
    assert err.value.classification == FailureClassification.TRANSIENT_INFRA_ERROR  # OpenAI's error wins


def test_claude_invalid_json_reports_invalid_response_directly():
    router = Router([], [_claude_ok("no json here")])
    fb = AnthropicChatClient(
        api_key=CLAUDE_KEY, base_url=f"https://{CLAUDE_HOST}", transport=httpx.MockTransport(router)
    )
    with pytest.raises(LLMClientError) as err:
        fb.generate_json("s", "u")
    assert err.value.classification == FailureClassification.INVALID_RESPONSE


def test_param_adaptation_on_400_is_learned_per_model():
    router = Router(
        [_openai_err(500)],
        [_claude_err(400, "`output_config.effort` is not supported for this model"), _claude_ok()],
    )
    fb = AnthropicChatClient(
        api_key=CLAUDE_KEY, heavy_model="claude-test-4", base_url=f"https://{CLAUDE_HOST}",
        transport=httpx.MockTransport(router),
    )
    client = OpenAIChatClient(api_key=OPENAI_KEY, model="gpt-4.1", fallback_models=[], fallback_client=fb)
    client._client = httpx.Client(transport=httpx.MockTransport(router))
    assert client.generate_json("s", "u") == {"result": "claude"}
    assert router.count(CLAUDE_HOST) == 2
    assert "output_config" in router.body(CLAUDE_HOST, 0)
    assert "output_config" not in router.body(CLAUDE_HOST, 1)
    assert "effort" in claude_param_overrides.dropped("claude-test-4")


def test_unrelated_400_is_not_adapted_and_classified():
    router = Router([], [_claude_err(400, "messages: text content blocks must be non-empty")])
    fb = AnthropicChatClient(
        api_key=CLAUDE_KEY, base_url=f"https://{CLAUDE_HOST}", transport=httpx.MockTransport(router)
    )
    with pytest.raises(LLMClientError) as err:
        fb.generate_json("s", "u")
    assert err.value.classification == FailureClassification.CLIENT_ERROR
    assert router.count(CLAUDE_HOST) == 1


def test_claude_status_classification():
    def cls(status, msg=""):
        return classify_anthropic_status(status, _claude_err(status, msg))

    assert cls(400, "Your credit balance is too low to access the API") == FailureClassification.QUOTA_EXHAUSTED
    assert cls(429) == FailureClassification.RATE_LIMIT_EXHAUSTED
    assert cls(529) == FailureClassification.TRANSIENT_INFRA_ERROR
    assert cls(401) == FailureClassification.AUTH_ERROR
    assert cls(404) == FailureClassification.MODEL_UNAVAILABLE
    assert cls(413) == FailureClassification.CLIENT_ERROR


def test_claude_param_overrides_thread_safe():
    import threading

    reg = ClaudeParamOverrides()
    threads = [threading.Thread(target=lambda i=i: [reg.record(f"m{i % 3}", "temperature"), reg.dropped("m0")])
               for i in range(16)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert all(reg.dropped(f"m{i}") == {"temperature"} for i in range(3))


# -- budget / lanes -----------------------------------------------------------------------

def test_live_lane_skips_fallback_when_under_four_seconds():
    router = Router([_openai_err(500)], [_claude_ok()])
    client = _build(router)
    with llm_call_budget(3.0, lane=LANE_LIVE):
        with pytest.raises(LLMClientError):
            client.generate_json("s", "u")
    assert router.count(CLAUDE_HOST) == 0


def test_live_lane_uses_fallback_with_enough_budget():
    router = Router([_openai_err(500)], [_claude_ok()])
    client = _build(router)
    with llm_call_budget(12.0, lane=LANE_LIVE):
        assert client.generate_json("s", "u") == {"result": "claude"}


def test_batch_lane_uses_fallback():
    router = Router([_openai_err(429, "insufficient_quota")], [_claude_ok()])
    with llm_call_budget(60.0, lane=LANE_BATCH):
        assert _build(router).generate_json("s", "u") == {"result": "claude"}


# -- configuration --------------------------------------------------------------------------

def test_settings_default_enabled_only_with_key(monkeypatch):
    assert not load_fallback_settings({}).enabled
    s = load_fallback_settings({"CLAUDE_API_KEY": "k"})
    assert s.enabled and s.heavy_model == "claude-haiku-5-5" and s.fast_model == "claude-haiku-5-5"
    assert load_fallback_settings({"ANTHROPIC_API_KEY": "k"}).enabled  # alias
    assert not load_fallback_settings({"CLAUDE_API_KEY": "k", "LLM_FALLBACK_PROVIDER": ""}).enabled
    assert not load_fallback_settings({"CLAUDE_API_KEY": "k", "LLM_FALLBACK_PROVIDER": "off"}).enabled
    s = load_fallback_settings(
        {"CLAUDE_API_KEY": "k", "LLM_FALLBACK_HEAVY_MODEL": "claude-sonnet-5-5", "LLM_FALLBACK_FAST_MODEL": "x"}
    )
    assert (s.heavy_model, s.fast_model) == ("claude-sonnet-5-5", "x")


def test_missing_claude_key_means_no_fallback_and_no_error(monkeypatch):
    assert fallback_module.build_fallback_client() is None
    client = create_llm_client(provider="openai", api_key=OPENAI_KEY)
    assert client.describe()["fallback"] is None
    monkeypatch.setenv("CLAUDE_API_KEY", CLAUDE_KEY)
    assert fallback_module.fallback_enabled()
    client = create_llm_client(provider="openai", api_key=OPENAI_KEY)
    assert client.describe()["fallback"]["provider"] == "anthropic"


# -- key hygiene ------------------------------------------------------------------------------

def test_keys_never_leak(caplog):
    caplog.set_level(logging.DEBUG)
    router = Router([_openai_err(429, "insufficient_quota")], [_claude_err(500, etype="api_error")])
    client = _build(router)
    with pytest.raises(LLMClientError) as err:
        client.generate_json("s", "u")
    router2 = Router([_openai_err(500)], [_claude_ok()])
    client2 = _build(router2)
    client2.generate_json("s", "u")
    fb = client2._fallback
    blob = " ".join(
        [repr(client), repr(fb), str(client.describe()), str(fb.describe()), str(err.value),
         str(client2.describe()), caplog.text]
    )
    assert CLAUDE_KEY not in blob and OPENAI_KEY not in blob
    assert "provider=anthropic" in caplog.text and "input_tokens=11" in caplog.text


def test_describe_reports_fallback_models():
    client = _build(Router([_openai_ok()]))
    info = client.describe()
    assert info["fallback"] == {
        "provider": "anthropic", "base_url": f"https://{CLAUDE_HOST}",
        "models": ["claude-haiku-5-5"], "has_key": True,
    }
