from unittest.mock import MagicMock

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from interview.llm_service import (
    ROUTE_FALLBACK_SPOKEN,
    ROUTE_REDIRECT_BARRIER_SPOKEN,
    LLMService,
    RouteNextTurnResult,
    truncate_route_reason,
)


def _request(**overrides):
    kwargs = {
        "session_id": "s1",
        "language_preference": "en",
        "current_question_text": "Tell me about yourself.",
        "answer_text": "",
        "encourage_count": 0,
        "clarify_count": 0,
    }
    kwargs.update(overrides)
    return pb2.RouteNextTurnRequest(**kwargs)


def test_route_next_turn_uses_tool_call() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "encourage",
        "arguments": {
            "spoken_text": "Take your time — what comes to mind?",
            "reason": "silent",
        },
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request())

    assert result.action == "encourage"
    assert "time" in result.spoken_text.lower()
    client.generate_tool_call.assert_called_once()
    assert client.generate_json.call_count == 0


def test_route_next_turn_redirect_tool() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "redirect",
        "arguments": {
            "spoken_text": "Let's stay with the interview question for now.",
            "reason": "salary",
        },
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(answer_text="How much does this role pay?")
    )

    assert result.action == "redirect"
    assert "interview" in result.spoken_text.lower()


def test_route_next_turn_move_next_maps_to_next() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "move_next_question",
        "arguments": {"spoken_text": "Thanks — let's continue."},
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(answer_text="I led a team of five engineers for two years.")
    )

    assert result.action == "next"


def test_route_next_turn_consecutive_redirect_cap_skips_llm() -> None:
    client = MagicMock()
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(answer_text="What is the salary?"),
        consecutive_redirects=1,
    )

    assert result.action == "next"
    assert result.spoken_text == ROUTE_REDIRECT_BARRIER_SPOKEN["en"]
    client.generate_tool_call.assert_not_called()


def test_route_next_turn_unknown_tool_falls_back() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "advice",
        "arguments": {"spoken_text": "You should quit."},
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request())

    assert result.action == "next"
    assert result.spoken_text == ROUTE_FALLBACK_SPOKEN["en"]


def test_route_next_turn_empty_spoken_falls_back() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "clarify",
        "arguments": {"spoken_text": "   "},
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request())

    assert result.action == "next"
    assert result.spoken_text == ROUTE_FALLBACK_SPOKEN["en"]


def test_route_next_turn_legacy_json_when_no_tool_api() -> None:
    client = MagicMock(spec=["generate_json"])
    client.generate_json.return_value = {
        "action": "clarify",
        "spoken_text": "Can you give an example?",
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request(answer_text="ok"))

    assert result.action == "clarify"
    client.generate_json.assert_called_once()


def test_route_next_turn_result_model_normalizes_action() -> None:
    parsed = RouteNextTurnResult.model_validate(
        {"action": "Clarify", "spoken_text": "Can you give an example?"}
    )
    assert parsed.action == "clarify"
    mapped = RouteNextTurnResult.model_validate(
        {"action": "move_next_question", "spoken_text": "Thanks."}
    )
    assert mapped.action == "next"


def test_truncate_route_reason_caps_at_ten_words() -> None:
    long = "one two three four five six seven eight nine ten eleven twelve"
    assert truncate_route_reason(long) == "one two three four five six seven eight nine ten"
    assert truncate_route_reason("vague on-topic") == "vague on-topic"
    assert truncate_route_reason("  ") == ""


def test_route_next_turn_truncates_long_tool_reason() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "clarify",
        "arguments": {
            "spoken_text": "Can you give a concrete example?",
            "reason": (
                "candidate mixed a short docker note with a long salary digression "
                "so we probe the on topic part"
            ),
        },
    }
    service = LLMService(llm_client=client)
    result = service.route_next_turn(
        _request(answer_text="I used Docker a bit. Also what is the salary band?")
    )
    assert result.action == "clarify"
    assert len(result.reason.split()) <= 10


def test_route_tools_distinguish_clarify_and_redirect() -> None:
    from interview.llm_service import ROUTE_NEXT_TURN_TOOLS

    by_name = {t["function"]["name"]: t["function"]["description"] for t in ROUTE_NEXT_TURN_TOOLS}
    assert "MIXED" in by_name["clarify"] or "mixed" in by_name["clarify"].lower()
    assert "salary" in by_name["redirect"].lower()
    assert "on-topic" in by_name["redirect"].lower() or "OFF-SCOPE" in by_name["redirect"]
