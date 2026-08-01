"""Guard tests for the shared test doubles.

These are the tests that would have caught the LLMService constructor rename
on the day it landed, instead of leaving ~40 tests silently broken.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.llm_provider import LLMClient  # noqa: E402

from tests.fakes import FakeLLMClient, RecordedCall  # noqa: E402


class TestProtocolConformance:
    def test_fake_satisfies_llm_client_protocol(self):
        assert isinstance(FakeLLMClient(), LLMClient)

    def test_fake_with_tool_calls_satisfies_protocol(self):
        assert isinstance(FakeLLMClient(supports_tool_calls=True), LLMClient)

    def test_generate_json_signature_matches_protocol(self):
        """Keyword names must match what LLMService/routing actually pass."""
        import inspect

        expected = inspect.signature(LLMClient.generate_json).parameters.keys()
        actual = inspect.signature(FakeLLMClient.generate_json).parameters.keys()
        assert list(expected) == list(actual)


class TestToolCallCapability:
    def test_tool_calls_hidden_by_default(self):
        """routing.py probes with callable(getattr(client, ...)) — must be False."""
        fake = FakeLLMClient()
        assert callable(getattr(fake, "generate_tool_call", None)) is False

    def test_tool_calls_exposed_when_requested(self):
        fake = FakeLLMClient(supports_tool_calls=True)
        assert callable(getattr(fake, "generate_tool_call", None)) is True


class TestResponseQueue:
    def test_responses_consumed_in_order(self):
        fake = FakeLLMClient([{"n": 1}, {"n": 2}])
        assert fake.generate_json("s", "u") == {"n": 1}
        assert fake.generate_json("s", "u") == {"n": 2}

    def test_queued_exception_is_raised(self):
        fake = FakeLLMClient([RuntimeError("boom")])
        with pytest.raises(RuntimeError, match="boom"):
            fake.generate_json("s", "u")

    def test_unexpected_extra_call_fails_loudly(self):
        fake = FakeLLMClient([{"n": 1}])
        fake.generate_json("s", "u")
        with pytest.raises(AssertionError, match="no queued response"):
            fake.generate_json("s", "u")

    def test_default_covers_unbounded_calls(self):
        fake = FakeLLMClient(default={"ok": True})
        for _ in range(5):
            assert fake.generate_json("s", "u") == {"ok": True}
        assert fake.call_count == 5

    def test_queue_helper_appends(self):
        fake = FakeLLMClient()
        fake.queue({"a": 1}, {"b": 2})
        assert fake.generate_json("s", "u") == {"a": 1}
        assert fake.generate_json("s", "u") == {"b": 2}


class TestCallRecording:
    def test_records_prompts_and_params(self):
        fake = FakeLLMClient([{"ok": True}])
        fake.generate_json("sys-prompt", "user-prompt", temperature=0.7, max_tokens=123)

        assert fake.call_count == 1
        call = fake.last_call
        assert isinstance(call, RecordedCall)
        assert call.method == "generate_json"
        assert call.system_prompt == "sys-prompt"
        assert call.user_prompt == "user-prompt"
        assert call.temperature == 0.7
        assert call.max_tokens == 123

    def test_prompts_returns_user_prompts_in_order(self):
        fake = FakeLLMClient([{"a": 1}, {"b": 2}])
        fake.generate_json("s", "first")
        fake.generate_json("s", "second")
        assert fake.prompts() == ["first", "second"]

    def test_tool_call_records_tools_and_choice(self):
        fake = FakeLLMClient([{"name": "encourage"}], supports_tool_calls=True)
        tools = [{"type": "function", "function": {"name": "encourage"}}]
        fake.generate_tool_call("s", "u", tools=tools)

        call = fake.last_call
        assert call.method == "generate_tool_call"
        assert call.tools == tools
        assert call.tool_choice == "required"

    def test_last_call_without_calls_raises(self):
        with pytest.raises(AssertionError, match="no calls recorded"):
            _ = FakeLLMClient().last_call
