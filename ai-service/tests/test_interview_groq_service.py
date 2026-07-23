from unittest.mock import MagicMock

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from interview.llm_service import GREETING_FALLBACK, LLMService


def test_greeting_uses_injected_groq_client() -> None:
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


def test_greeting_uses_static_fallback_after_groq_chain_failure() -> None:
    client = MagicMock()
    client.generate_json.side_effect = RuntimeError("all Groq models unavailable")
    service = LLMService(llm_client=client)

    result = service.generate_greeting(
        pb2.QuestionRequest(session_id="session-1", is_greeting=True),
        language_preference="vi",
    )

    assert result.question_text == GREETING_FALLBACK["vi"]
    assert result.topic == "greeting"
