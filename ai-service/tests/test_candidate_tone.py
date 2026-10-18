"""R4-I: friendly interviewer persona, language-consistent fixed texts, router-error safety."""

import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from interview import question_gen
from interview.turn_routing import prompts as route_prompts
from interview.turn_routing.response_policy import (
    pick_bridge,
    route_next_turn_fallback,
)

VI_DIACRITICS = re.compile(
    r"[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]", re.I
)
# Common English function words that must never appear in Vietnamese fixed text
# (product names such as TalentLens are fine).
EN_WORDS = re.compile(r"\b(the|and|you|your|please|question|thank|let's|ready)\b", re.I)
VI_FORBIDDEN_ADDRESS = re.compile(r"(?<!\w)(anh|em|chị)(?!\w)", re.I)


def _fixed_text_tables():
    tables = {
        "GREETING_FALLBACK": question_gen.GREETING_FALLBACK,
        "GREETING_STUB": question_gen.GREETING_STUB,
        "STUB_QUESTION_TEXT": question_gen.STUB_QUESTION_TEXT,
    }
    for name in dir(route_prompts):
        value = getattr(route_prompts, name)
        if name.startswith("ROUTE_") and isinstance(value, dict) and set(value) == {"en", "vi"}:
            tables[name] = value
    return tables


def _flatten(value):
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [s for v in value.values() for s in _flatten(v)]
    return [s for v in value for s in _flatten(v)]


def test_vi_fixed_texts_have_no_english_and_use_toi_ban():
    tables = _fixed_text_tables()
    assert "ROUTE_BRIDGE_POOL_NEXT" in tables and "ROUTE_REPEAT_QUESTION_TEMPLATE" in tables
    for name, table in tables.items():
        for text in _flatten(table["vi"]):
            assert VI_DIACRITICS.search(text), (name, text)
            assert not EN_WORDS.search(text), (name, text)
            # "tiếng Anh" is the language name, not a form of address.
            assert not VI_FORBIDDEN_ADDRESS.search(text.replace("tiếng Anh", "")), (name, text)
    for text in _flatten(question_gen.STUB_EVALUATION["vi"]):
        assert VI_DIACRITICS.search(text) and not EN_WORDS.search(text), text


def test_en_fixed_texts_have_no_vietnamese():
    for name, table in _fixed_text_tables().items():
        for text in _flatten(table["en"]):
            assert not VI_DIACRITICS.search(text), (name, text)
    for text in _flatten(question_gen.STUB_EVALUATION["en"]):
        assert not VI_DIACRITICS.search(text), text


def test_persona_is_friendly_assistant_not_proctor():
    for lang in ("en", "vi"):
        for text in (question_gen.GREETING_FALLBACK[lang], question_gen.GREETING_STUB[lang]):
            assert "Proctor" not in text
            assert question_gen.INTERVIEWER_PERSONA[lang] in text
    vi = question_gen.GREETING_FALLBACK["vi"]
    assert "nhắc lại câu hỏi" in vi and "tiếng Anh" in vi and "đúng tuyệt đối" in vi
    en = question_gen.GREETING_FALLBACK["en"]
    assert "repeat" in en and "Vietnamese" in en and "perfect answer" in en
    # Voice-first help: the greeting names the spoken phrases once.
    assert '"cho tôi suy nghĩ chút"' in vi and '"nhắc lại câu hỏi"' in vi
    assert '"repeat the question"' in en and '"let me think"' in en
    assert '"repeat the question"' in question_gen.GREETING_SYSTEM_PROMPT
    assert "Introduce yourself briefly as the TalentLens interview assistant" in (
        question_gen.GREETING_SYSTEM_PROMPT
    )


def test_vi_language_instruction_allows_terms_and_quotes():
    vi = question_gen.LANGUAGE_SYSTEM_INSTRUCTIONS["vi"]
    assert "Do not use any English" not in vi
    assert "technical terms" in vi and "verbatim" in vi and '"tôi"' in vi


def test_router_prompt_has_no_anh_em_example():
    from interview.turn_routing import tool_schema

    blob = route_prompts.ROUTE_NEXT_TURN_SYSTEM_PROMPT + repr(tool_schema.ROUTE_NEXT_TURN_TOOLS)
    assert "Anh nghe em" not in blob
    assert "Vietnamese, English, or a mix" in blob


def test_bridge_pool_is_deterministic_and_varied():
    pool = route_prompts.ROUTE_BRIDGE_POOL_NEXT
    first = [pick_bridge(pool, "vi", "sess-1", t) for t in range(20)]
    again = [pick_bridge(pool, "vi", "sess-1", t) for t in range(20)]
    assert first == again
    assert len(set(first)) >= 3
    assert all(b in pool["vi"] for b in first)
    assert pick_bridge(pool, "xx", "s", 1) in pool["en"]


def _req(**kw):
    base = {
        "session_id": "s1",
        "language_preference": "vi",
        "current_question_text": "Bạn hãy giới thiệu về dự án gần nhất?",
        "answer_text": "",
    }
    base.update(kw)
    return pb2.RouteNextTurnRequest(**base)


def test_router_error_without_answer_repeats_question_once():
    first = route_next_turn_fallback("vi", "boom", request=_req())
    assert first.action == "meta"
    assert first.spoken_text.endswith("Bạn hãy giới thiệu về dự án gần nhất?")

    history = [
        pb2.ConversationTurn(role="assistant", text="Bạn hãy giới thiệu về dự án gần nhất?"),
        pb2.ConversationTurn(role="assistant", text=first.spoken_text),
    ]
    second = route_next_turn_fallback("vi", "boom", request=_req(conversation_history=history))
    assert second.action == "next"
    assert second.spoken_text in route_prompts.ROUTE_BRIDGE_POOL_NEXT["vi"]


def test_router_error_repeat_resets_for_a_new_question():
    history = [
        pb2.ConversationTurn(role="assistant", text="Câu hỏi cũ?"),
        pb2.ConversationTurn(
            role="assistant", text="Xin lỗi bạn, tôi nhắc lại câu hỏi nhé: Câu hỏi cũ?"
        ),
        pb2.ConversationTurn(role="assistant", text="Bạn hãy giới thiệu về dự án gần nhất?"),
    ]
    out = route_next_turn_fallback("vi", "boom", request=_req(conversation_history=history))
    assert out.action == "meta"


def test_router_error_with_substantive_answer_moves_on_neutrally():
    answer = (
        "Dự án gần nhất của tôi là xây dựng hệ thống thanh toán dùng Kafka "
        "và Postgres cho khách hàng"
    )
    out = route_next_turn_fallback("vi", "boom", request=_req(answer_text=answer))
    assert out.action == "next"
    assert out.spoken_text in route_prompts.ROUTE_BRIDGE_POOL_NEXT["vi"]


def test_router_fallback_without_request_keeps_legacy_next():
    out = route_next_turn_fallback("en", "stub_no_llm")
    assert out.action == "next"
    assert out.spoken_text == route_prompts.ROUTE_FALLBACK_SPOKEN["en"]


def test_servicer_stub_question_follows_session_language():
    assert not VI_DIACRITICS.search(question_gen.STUB_QUESTION_TEXT["en"])
    assert VI_DIACRITICS.search(question_gen.STUB_QUESTION_TEXT["vi"])
    assert question_gen.session_language("fr") == "en"


def _servicer_ctx(lang: str):
    from unittest.mock import MagicMock

    import grpc

    ctx = MagicMock(spec=grpc.ServicerContext)
    ctx.is_active.return_value = True
    ctx.invocation_metadata.return_value = [("x-language-preference", lang)]
    return ctx


def _stub_servicer():
    from ai_servicer import AIServiceServicer
    from infrastructure.service_registry import ServiceRegistry

    return AIServiceServicer(ServiceRegistry())


def test_servicer_stubs_speak_the_session_language():
    servicer = _stub_servicer()
    q = servicer.GenerateQuestion(pb2.QuestionRequest(session_id="s"), _servicer_ctx("vi"))
    assert q.question_text == question_gen.STUB_QUESTION_TEXT["vi"]
    greet = servicer.GenerateQuestion(
        pb2.QuestionRequest(session_id="s", is_greeting=True), _servicer_ctx("vi")
    )
    assert greet.question_text == question_gen.GREETING_STUB["vi"]
    ev = servicer.EvaluateAnswer(pb2.EvaluationRequest(session_id="s"), _servicer_ctx("vi"))
    assert list(ev.strengths) == question_gen.STUB_EVALUATION["vi"]["strengths"]
    route = servicer.RouteNextTurn(
        pb2.RouteNextTurnRequest(session_id="s", language_preference="vi"), _servicer_ctx("vi")
    )
    assert route.action == "next"
    assert route.spoken_text == route_prompts.ROUTE_FALLBACK_SPOKEN["vi"]


def test_servicer_evaluate_session_stub_never_invents_a_score():
    servicer = _stub_servicer()
    for lang in ("vi", "en"):
        out = servicer.EvaluateSession(
            pb2.SessionEvaluationRequest(session_id="s"), _servicer_ctx(lang)
        )
        assert out.overall_score == 0.0
        assert out.summary_text == question_gen.STUB_SESSION_EVALUATION_SUMMARY[lang]
        assert "[needs_human_review]" in out.summary_text
