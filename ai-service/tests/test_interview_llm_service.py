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
