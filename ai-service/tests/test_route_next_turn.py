from unittest.mock import MagicMock
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from interview.llm_service import (
    ROUTE_REDIRECT_BARRIER_SPOKEN,
    LLMService,
    RouteNextTurnResult,
    truncate_route_reason,
)
from interview.turn_routing.prompts import ROUTE_BRIDGE_POOL_NEXT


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
        "name": "clarify",
        "arguments": {
            "spoken_text": "Which part of that project did you own yourself?",
            "reason": "thin",
        },
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request(answer_text="I worked on a payments project."))

    assert result.action == "clarify"
    assert "project" in result.spoken_text.lower()
    client.generate_tool_call.assert_called_once()
    assert client.generate_json.call_count == 0
    # A real answer is never offered the encourage tool (model over-picked it).
    tools = client.generate_tool_call.call_args.kwargs["tools"]
    assert "encourage" not in {t["function"]["name"] for t in tools}


def test_silent_turn_is_encouraged_without_llm() -> None:
    client = MagicMock()
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request(answer_text="  uh, um... "))

    assert result.action == "encourage"
    assert result.reason == "fast_path:near_empty"
    assert result.spoken_text
    client.generate_tool_call.assert_not_called()
    client.generate_json.assert_not_called()


def test_silent_again_after_encourage_moves_on_without_llm() -> None:
    client = MagicMock()
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request(answer_text="", encourage_count=1))

    assert result.action == "next"
    assert result.spoken_text in ROUTE_BRIDGE_POOL_NEXT["en"]
    client.generate_tool_call.assert_not_called()


def test_silent_turn_with_partial_context_still_asks_llm() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "encourage",
        "arguments": {"spoken_text": "I heard something about React, go on?"},
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(answer_text="", conversational_context="I used React for")
    )

    assert result.action == "encourage"
    tools = client.generate_tool_call.call_args.kwargs["tools"]
    assert "encourage" in {t["function"]["name"] for t in tools}


def test_route_next_turn_labels_partial_context_as_unverified() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "clarify",
        "arguments": {
            "spoken_text": "I heard you mention React. Could you clarify your experience?",
            "reason": "partial needs clarification",
        },
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(
            conversational_context="I worked with React for two years",
            context_source="partial_fallback",
            context_confidence=0.62,
        )
    )

    assert result.action == "clarify"
    prompt = client.generate_tool_call.call_args.kwargs["user_prompt"]
    # Untrusted text now sits in labelled data blocks (prompt-injection guard).
    assert (
        "Candidate answer (empty if silent):\n"
        "<<<BEGIN CANDIDATE_ANSWER>>>\n(silent)\n<<<END CANDIDATE_ANSWER>>>"
    ) in prompt
    assert (
        "Unverified conversational context:\n"
        "<<<BEGIN CONVERSATIONAL_CONTEXT>>>\nI worked with React for two years"
    ) in prompt
    assert "Context provenance: partial_fallback; confidence: 0.62" in prompt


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


# R-31 invalid / unknown tool call -> deterministic fallback, never a missing question
def test_route_next_turn_unknown_tool_falls_back() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "advice",
        "arguments": {"spoken_text": "You should quit."},
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request(answer_text="Not sure."))

    # Router error + no substantive answer yet → repeat the question (R4-I),
    # never silently skip it.
    assert result.action == "meta"
    assert result.spoken_text.endswith("Tell me about yourself.")


# R-31 empty spoken text -> deterministic fallback
def test_route_next_turn_empty_spoken_falls_back() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "clarify",
        "arguments": {"spoken_text": "   "},
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(answer_text="I led the migration of our billing service to Kubernetes last year.")
    )

    # Substantive answer → move on with a neutral pooled bridge.
    assert result.action == "next"
    assert result.spoken_text in ROUTE_BRIDGE_POOL_NEXT["en"]


def test_route_next_turn_applies_language_validation_to_spoken_text() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "clarify",
        "arguments": {
            "spoken_text": "Could you give a concrete example?",
            "reason": "thin answer",
        },
    }
    service = LLMService(llm_client=client)
    service._validate_language = MagicMock(return_value=False)

    result = service.route_next_turn(
        _request(language_preference="vi", answer_text="Em chÆ°a rĂµ lắm.")
    )

    assert result.action == "clarify"
    service._validate_language.assert_called_once_with(result.spoken_text, "vi")


def test_route_next_turn_legacy_json_when_no_tool_api() -> None:
    client = MagicMock(spec=["generate_json"])
    client.generate_json.return_value = {
        "action": "clarify",
        "spoken_text": "Can you give an example?",
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(_request(answer_text="maybe Redis"))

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


def test_route_next_turn_overlap_hits_from_previous_topics() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "clarify",
        "arguments": {
            "spoken_text": "Noted on polymorphism. Back to REST — how do you version APIs?",
            "reason": "overlap plus current",
            "overlap_hits": [
                {
                    "question_index": 1,
                    "excerpt": "I used polymorphism for the strategy",
                    "confidence": 0.92,
                    "evidence": "polymorphism",
                    "is_explicit": True,
                },
                {"question_index": 99, "excerpt": "ignored"},
            ],
        },
    }
    service = LLMService(llm_client=client)
    topic = pb2.PreviousTopic(
        question_index=1,
        question_text="Explain OOP.",
        expected_concepts=["polymorphism"],
    )
    result = service.route_next_turn(
        _request(
            current_question_text="What is REST?",
            answer_text="For REST I use JSON. Also polymorphism via strategy pattern.",
            previous_topics=[topic],
        )
    )
    assert result.action == "clarify"
    hits = list(result.overlap_hits)
    assert len(hits) == 1
    assert hits[0].question_index == 1
    assert "polymorphism" in hits[0].excerpt.lower()


def test_format_previous_topics_trims_answer() -> None:
    from interview.routing import format_previous_topics_block

    topic = pb2.PreviousTopic(
        question_index=2,
        question_text="What is Docker?",
        expected_concepts=["containers"],
        answer_so_far="x" * 400,
    )
    block = format_previous_topics_block(
        pb2.RouteNextTurnRequest(previous_topics=[topic])
    )
    assert "Q2:" in block
    assert "containers" in block
    assert len(block) < 500


def test_route_tools_distinguish_clarify_and_redirect() -> None:
    from interview.llm_service import ROUTE_NEXT_TURN_TOOLS

    by_name = {t["function"]["name"]: t["function"]["description"] for t in ROUTE_NEXT_TURN_TOOLS}
    assert "MIXED" in by_name["clarify"] or "mixed" in by_name["clarify"].lower()
    assert "salary" in by_name["redirect"].lower()
    assert "on-topic" in by_name["redirect"].lower() or "OFF-SCOPE" in by_name["redirect"]
    assert "PREVIOUS_TOPICS" in by_name["redirect"] or "overlap" in by_name["redirect"].lower()
    clarify = next(t for t in ROUTE_NEXT_TURN_TOOLS if t["function"]["name"] == "clarify")
    params = clarify["function"]["parameters"]["properties"]
    assert "overlap_hits" in params
    # Every route action can report evidence, but only for canonical concepts
    # the candidate explicitly said. Temporal remains the final policy owner.
    assert "concepts_covered_delta" in params
    assert "relevance" in params
    # Route turns no longer ask for missing_concepts (only logged; costs latency).
    assert "missing_concepts" not in params
    assert "follow_up" in by_name
    assert "confirm" in by_name
    assert "sibling" in by_name["follow_up"].lower() or "explicit" in by_name["follow_up"].lower()


def test_follow_up_explicit_kafka_with_overlap() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "follow_up",
        "arguments": {
            "spoken_text": "How do you tune Kafka consumer lag?",
            "reason": "explicit kafka",
            "topic": "Kafka Consumer",
            "confidence": 0.93,
            "evidence": "Kafka Consumer",
            "is_explicit": True,
            "value": "high",
            "overlap_hits": [
                {
                    "question_index": 7,
                    "excerpt": "Kafka Consumer",
                    "confidence": 0.93,
                    "evidence": "Kafka Consumer",
                    "is_explicit": True,
                }
            ],
        },
    }
    service = LLMService(llm_client=client)
    prior = pb2.PreviousTopic(
        question_index=7,
        question_text="Explain Kafka consumers.",
        expected_concepts=["consumer groups"],
    )
    result = service.route_next_turn(
        _request(
            current_question_text="Tell me about a challenging project.",
            answer_text="We used Redis and a Kafka Consumer for the pipeline.",
            previous_topics=[prior],
        )
    )
    assert result.action == "follow_up"
    assert result.follow_up.topic == "Kafka Consumer"
    assert result.follow_up.is_explicit
    hits = list(result.overlap_hits)
    assert len(hits) == 1
    assert hits[0].question_index == 7


def test_follow_up_inferred_docker_networking_stripped() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "follow_up",
        "arguments": {
            "spoken_text": "How do you design Docker networking?",
            "reason": "inferred",
            "topic": "Docker networking",
            "confidence": 0.9,
            "evidence": "Docker",
            "is_explicit": False,
            "value": "high",
        },
    }
    service = LLMService(llm_client=client)
    result = service.route_next_turn(
        _request(answer_text="Em dùng Docker.")
    )
    assert result.action == "next"
    assert not result.follow_up.topic


def test_follow_up_evidence_not_in_transcript_stripped() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "follow_up",
        "arguments": {
            "spoken_text": "How do you use Cilium?",
            "reason": "hallucinated evidence",
            "topic": "Cilium",
            "confidence": 0.94,
            "evidence": "Cilium",
            "is_explicit": True,
            "value": "high",
        },
    }
    service = LLMService(llm_client=client)
    result = service.route_next_turn(
        _request(answer_text="Em dùng Docker.")
    )
    assert result.action == "next"


def test_confirm_on_mangled_asr() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "confirm",
        "arguments": {
            "spoken_text": "Anh nghe em nhắc đến Cilium, đúng không?",
            "reason": "asr mangle",
            "topic": "Cilium",
            "confidence": 0.70,
            "evidence": "li um",
            "is_explicit": True,
            "value": "high",
        },
    }
    service = LLMService(llm_client=client)
    result = service.route_next_turn(
        _request(
            language_preference="vi",
            answer_text="Em dùng li um cho network policy.",
        )
    )
    assert result.action == "confirm"
    assert result.follow_up.topic == "Cilium"
    assert result.follow_up.evidence == "li um"
    assert "Cilium" in result.spoken_text or "cilium" in result.spoken_text.lower()


def test_overlap_low_confidence_dropped() -> None:
    from interview.routing import parse_overlap_hits

    hits = parse_overlap_hits(
        [
            {
                "question_index": 7,
                "excerpt": "maybe kafka",
                "confidence": 0.4,
                "evidence": "kafka",
                "is_explicit": True,
            }
        ],
        allowed_indexes={7},
        answer_text="maybe kafka",
    )
    assert hits == []


def test_confirm_yes_skips_evidence_in_current_answer() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "follow_up",
        "arguments": {
            "spoken_text": "Em xử lý node failure với Cilium thế nào?",
            "reason": "confirmed",
            "topic": "Cilium",
            "confidence": 0.70,
            "evidence": "Cilium",
            "is_explicit": True,
            "value": "high",
        },
    }
    service = LLMService(llm_client=client)
    result = service.route_next_turn(
        _request(
            language_preference="vi",
            answer_text="Đúng.",
            pending_confirm_topic="Cilium",
        )
    )
    assert result.action == "follow_up"
    assert result.follow_up.topic == "Cilium"


# --- meta (interaction) turns -------------------------------------------------


def test_route_next_turn_meta_logistics_reanchors_to_question() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "meta",
        "arguments": {
            "meta_subtype": "logistics",
            "spoken_text": "Yes, I can hear you.",
            "reason": "audio check",
        },
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(
            current_question_text="Explain database indexing.",
            answer_text="Can you hear me?",
        )
    )

    assert result.action == "meta"
    # Always steers back: the current question is re-read in the reply.
    assert "database indexing" in result.spoken_text.lower()


def test_route_next_turn_meta_decline_help_never_leaks_answer() -> None:
    """A candidate asking for the answer must be declined WITHOUT any concept leak."""
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "meta",
        "arguments": {
            "meta_subtype": "decline_help",
            # Model tries to leak the answer — must be discarded by the composer.
            "spoken_text": "Sure, the answer is idempotency and transactions.",
        },
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(
            current_question_text="How do you make an API safe to retry?",
            answer_text="Can you just tell me the answer?",
            expected_concepts=["idempotency", "transactions"],
        )
    )

    assert result.action == "meta"
    lowered = result.spoken_text.lower()
    assert "idempotency" not in lowered
    assert "transactions" not in lowered
    # Still re-anchors to the current question.
    assert "retry" in lowered


def test_route_next_turn_meta_logistics_drops_leaking_ack() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "meta",
        "arguments": {
            "meta_subtype": "logistics",
            # Even a "logistics" ack must not carry a rubric concept.
            "spoken_text": "Sure — hint: think about idempotency.",
        },
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(
            current_question_text="How do you make an API safe to retry?",
            answer_text="Can you give me a small hint?",
            expected_concepts=["idempotency"],
        )
    )

    assert result.action == "meta"
    assert "idempotency" not in result.spoken_text.lower()


def test_route_next_turn_meta_missing_subtype_defaults_to_decline() -> None:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "meta",
        "arguments": {"spoken_text": "ok"},
    }
    service = LLMService(llm_client=client)

    result = service.route_next_turn(
        _request(
            current_question_text="Describe your testing strategy.",
            answer_text="Can you answer this one for me?",
        )
    )

    assert result.action == "meta"
    # Safe default (decline) still re-anchors to the current question.
    assert "testing strategy" in result.spoken_text.lower()


# -- prompt-cache friendly ordering ------------------------------------------


def _captured_user_prompt(request) -> str:
    client = MagicMock()
    client.generate_tool_call.return_value = {
        "name": "move_next_question",
        "arguments": {"spoken_text": "Thanks, let's continue.", "relevance": 0.9},
    }
    LLMService(llm_client=client).route_next_turn(request)
    return client.generate_tool_call.call_args.kwargs["user_prompt"]


def test_route_prompt_keeps_session_constants_before_per_turn_fields() -> None:
    """Two turns of the same question share a prefix that already includes the
    JD/CV keywords and the current question, so OpenAI's prefix cache covers
    them; only the per-turn tail (counters, history, answer) differs."""
    session = {
        "session_id": "cache-s1",
        "current_question_text": "How do you size a Kafka partition count?",
        "job_description_text": "Backend engineer: Kafka, Kubernetes, PostgreSQL.",
        "cv_summary": "Five years building Golang services.",
        "expected_concepts": ["throughput", "consumer parallelism"],
    }
    first = _captured_user_prompt(
        _request(**session, answer_text="I start from target throughput.")
    )
    second = _captured_user_prompt(
        _request(
            **session,
            answer_text="Then I match consumers to partitions.",
            clarify_count=1,
            conversation_history=[
                pb2.ConversationTurn(role="candidate", text="I start from target throughput."),
            ],
        )
    )

    common = os.path.commonprefix([first, second])
    for constant in (
        "Kubernetes",
        "Golang",
        "How do you size a Kafka partition count?",
        "consumer parallelism",
    ):
        assert constant in common, constant
    assert "I start from target throughput." not in common
    assert "Then I match consumers" not in common


def test_route_prompt_ends_with_candidate_answer() -> None:
    prompt = _captured_user_prompt(
        _request(
            answer_text="UNIQUE-ANSWER-MARKER",
            job_description_text="Kubernetes",
            cv_summary="Golang",
        )
    )
    assert prompt.index("Kubernetes") < prompt.index("Golang")
    assert prompt.index("Golang") < prompt.index("Current question:")
    assert prompt.index("Encourage count") < prompt.index("UNIQUE-ANSWER-MARKER")
    assert "Candidate answer" in prompt.split("Context provenance:")[-1]


def test_route_tools_are_offered_in_precedence_order() -> None:
    from interview.llm_service import ROUTE_NEXT_TURN_TOOLS

    names = [t["function"]["name"] for t in ROUTE_NEXT_TURN_TOOLS]
    assert names == [
        "meta", "redirect", "confirm", "follow_up", "move_next_question", "clarify", "encourage",
    ]
