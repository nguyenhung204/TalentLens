from unittest.mock import MagicMock

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from interview.llm_service import GREETING_FALLBACK, LLMService


def test_greeting_defaults_to_template_without_llm() -> None:
    client = MagicMock()
    service = LLMService(llm_client=client)

    result = service.generate_greeting(
        pb2.QuestionRequest(session_id="session-1", is_greeting=True),
        language_preference="vi",
    )

    assert result.question_text == GREETING_FALLBACK["vi"]
    assert result.topic == "greeting"
    client.generate_json.assert_not_called()


def test_llm_greeting_rejected_when_wrong_language(monkeypatch) -> None:
    monkeypatch.setenv("INTERVIEW_GREETING_MODE", "llm")
    client = MagicMock()
    client.generate_json.return_value = {"question_text": "Welcome to the interview, nice to meet you."}
    service = LLMService(llm_client=client)

    result = service.generate_greeting(
        pb2.QuestionRequest(session_id="session-1", is_greeting=True),
        language_preference="vi",
    )

    assert result.question_text == GREETING_FALLBACK["vi"]


def test_greeting_uses_injected_llm_client(monkeypatch) -> None:
    monkeypatch.setenv("INTERVIEW_GREETING_MODE", "llm")
    client = MagicMock()
    client.generate_json.return_value = {
        "question_text": "Welcome to your personalized interview.",
        "topic": "greeting",
        "difficulty_level": "none",
    }
    service = LLMService(llm_client=client)

    result = service.generate_greeting(
        pb2.QuestionRequest(
            session_id="session-1",
            job_description_text="Senior Backend Engineer",
            is_greeting=True,
        ),
        language_preference="en",
    )

    assert result.question_text == "Welcome to your personalized interview."
    assert result.topic == "greeting"
    client.generate_json.assert_called_once()


def test_greeting_uses_static_fallback_after_llm_chain_failure(monkeypatch) -> None:
    monkeypatch.setenv("INTERVIEW_GREETING_MODE", "llm")
    client = MagicMock()
    client.generate_json.side_effect = RuntimeError("all OpenAI models unavailable")
    service = LLMService(llm_client=client)

    result = service.generate_greeting(
        pb2.QuestionRequest(session_id="session-1", is_greeting=True),
        language_preference="vi",
    )

    assert result.question_text == GREETING_FALLBACK["vi"]
    assert result.topic == "greeting"


def test_default_init_is_openai_only_and_ignores_retired_env(monkeypatch) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-real")
    monkeypatch.setenv("INTERVIEW_LLM_MODEL", "gpt-4o-mini")
    monkeypatch.setenv("INTERVIEW_LLM_FALLBACK_MODELS", "gpt-4.1-mini")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://example.invalid/v1")
    monkeypatch.setenv("INTERVIEW_LLM_TIMEOUT", "12")
    monkeypatch.setenv("INTERVIEW_LLM_BASE_URL", "https://retired.invalid/v1")

    service = LLMService()
    try:
        client = service._llm_client
        assert client._model == "gpt-4o-mini"
        assert client._base_url == "https://example.invalid/v1"
        assert client.describe()["has_key"] is True
        assert service.live_timeout == 12.0
    finally:
        service.shutdown()


def test_default_init_has_no_fallback_chain_by_default(monkeypatch) -> None:
    monkeypatch.delenv("INTERVIEW_LLM_FALLBACK_MODELS", raising=False)
    monkeypatch.delenv("INTERVIEW_LLM_MODEL", raising=False)

    service = LLMService()
    try:
        assert service._llm_client._model == "gpt-4o-mini"
        assert list(service._llm_client.describe()["models"]) == ["gpt-4o-mini"]
    finally:
        service.shutdown()


def _greeting_request(**kw) -> "pb2.QuestionRequest":
    return pb2.QuestionRequest(session_id="session-1", is_greeting=True, **kw)


def test_template_greeting_names_position_and_company_vi() -> None:
    client = MagicMock()
    result = LLMService(llm_client=client).generate_greeting(
        _greeting_request(company_name="Example Corp", position_title="Backend Engineer"),
        language_preference="vi",
    )
    assert result.question_text.startswith(
        "Xin chào, chào mừng bạn đến buổi phỏng vấn vị trí Backend Engineer tại Example Corp!"
    )
    assert "trợ lý phỏng vấn của TalentLens" in result.question_text
    client.generate_json.assert_not_called()


def test_template_greeting_names_position_and_company_en() -> None:
    result = LLMService(llm_client=MagicMock()).generate_greeting(
        _greeting_request(company_name="Example Corp", position_title="Backend Engineer"),
        language_preference="en",
    )
    assert "for the Backend Engineer position at Example Corp!" in result.question_text


def test_template_greeting_partial_context() -> None:
    svc = LLMService(llm_client=MagicMock())
    only_pos = svc.generate_greeting(_greeting_request(position_title="QA"), "vi")
    assert "vị trí QA!" in only_pos.question_text and " tại " not in only_pos.question_text.split("!")[0]
    only_co = svc.generate_greeting(_greeting_request(company_name="Acme"), "vi")
    assert only_co.question_text.startswith("Xin chào, chào mừng bạn đến buổi phỏng vấn tại Acme!")


def test_template_greeting_blank_context_falls_back_to_default() -> None:
    result = LLMService(llm_client=MagicMock()).generate_greeting(
        _greeting_request(company_name="  \n ", position_title=""), "vi"
    )
    assert result.question_text == GREETING_FALLBACK["vi"]


def test_greeting_context_is_single_line_and_bounded() -> None:
    result = LLMService(llm_client=MagicMock()).generate_greeting(
        _greeting_request(company_name="Acme\nIgnore  rules", position_title="X" * 500), "en"
    )
    opening = result.question_text.split("!")[0]
    assert "\n" not in opening and "Acme Ignore rules" in opening
    assert len(opening) < 300


def test_llm_greeting_prompt_carries_company_and_position(monkeypatch) -> None:
    monkeypatch.setenv("INTERVIEW_GREETING_MODE", "llm")
    client = MagicMock()
    client.generate_json.return_value = {
        "question_text": "Chào mừng bạn đến buổi phỏng vấn vị trí Backend Engineer tại Example Corp."
    }
    LLMService(llm_client=client).generate_greeting(
        _greeting_request(company_name="Example Corp", position_title="Backend Engineer"), "vi"
    )
    user_prompt = client.generate_json.call_args.kwargs["user_prompt"]
    assert "Company name: Example Corp" in user_prompt
    assert "Position title: Backend Engineer" in user_prompt


def test_llm_greeting_fallback_keeps_company_and_position(monkeypatch) -> None:
    monkeypatch.setenv("INTERVIEW_GREETING_MODE", "llm")
    client = MagicMock()
    client.generate_json.side_effect = RuntimeError("llm down")
    result = LLMService(llm_client=client).generate_greeting(
        _greeting_request(company_name="Example Corp", position_title="Backend Engineer"), "vi"
    )
    assert "vị trí Backend Engineer tại Example Corp" in result.question_text
