"""Integration tests for end-to-end bilingual interview language flow.

Tests the full flow through the gRPC servicer without calling the real LLM.
Verifies that:
1. Vietnamese language preference → system prompt contains Vietnamese instruction
2. English language preference → system prompt contains English instruction
3. has_cv=True + questions_asked=0 → phase resolves to "cv_discovery"
4. has_cv=False + questions_asked=0 → phase resolves to "warm_up"
5. questions_asked >= max → phase resolves to "structured"
6. Full flow from gRPC request through to LLM call

Validates: Requirements 1.1, 1.2, 3.1, 4.1, 7.2, 7.5
"""

import json
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx
import pytest

# Add src path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from ai_servicer import AIServiceServicer
from interview.llm_service import LLMService, LANGUAGE_SYSTEM_INSTRUCTIONS
from interview.flow_manager import (
    PHASE_CV_DISCOVERY,
    PHASE_WARM_UP,
    PHASE_STRUCTURED,
)
from infrastructure.service_registry import ServiceRegistry

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2


# --- Helpers ---


SAMPLE_LLM_RESPONSE = json.dumps({
    "question_text": "Tell me about your experience with distributed systems.",
    "topic": "system_design",
    "difficulty_level": "medium",
})


def _make_mock_grpc_context(metadata: list[tuple[str, str]]) -> MagicMock:
    """Create a mock gRPC ServicerContext with the given metadata."""
    context = MagicMock()
    context.invocation_metadata.return_value = metadata
    return context


def _make_question_request(
    session_id: str = "session-integration-1",
    question_index: int = 0,
) -> pb2.QuestionRequest:
    """Create a QuestionRequest for integration testing."""
    return pb2.QuestionRequest(
        session_id=session_id,
        job_description_text="Senior Python Engineer. Requirements: Python, microservices, AWS.",
        competencies=["backend", "system design"],
        cv_data=pb2.CVData(
            skills=["Python", "Docker", "Kubernetes"],
            experience=["5 years backend development"],
            education=["BSc Computer Science"],
            raw_text="Full CV content here.",
        ),
        question_index=question_index,
    )


def _mock_ollama_response(response_text: str) -> httpx.Response:
    """Create a mock httpx Response mimicking Ollama API."""
    return httpx.Response(
        status_code=200,
        json={"response": response_text},
        request=httpx.Request("POST", "http://test-ollama:11434/api/generate"),
    )


def _create_servicer_with_llm() -> tuple[AIServiceServicer, LLMService]:
    """Create an AIServiceServicer with a real LLMService (httpx client will be mocked)."""
    registry = ServiceRegistry()
    llm_service = LLMService(ollama_url="http://test-ollama:11434", model="test-model")
    registry.register("llm_service", llm_service)
    servicer = AIServiceServicer(registry)
    return servicer, llm_service


# --- Integration Tests: Vietnamese Language Flow ---


class TestVietnameseLanguageFlow:
    """Test that Vietnamese language preference produces Vietnamese-instructed prompts."""

    def test_vietnamese_preference_includes_vietnamese_instruction_in_system_prompt(self):
        """Full flow: Vietnamese language metadata → system prompt has Vietnamese instruction.

        Validates: Requirements 1.1, 7.2
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request()

        metadata = [
            ("x-language-preference", "vi"),
            ("x-interview-phase", "structured"),
            ("x-has-cv", "true"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            result = servicer.GenerateQuestion(request, context)

        assert len(captured_payloads) == 1
        system_prompt = captured_payloads[0]["system"]
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["vi"] in system_prompt
        assert result.question_text == "Tell me about your experience with distributed systems."

        llm_service.shutdown()

    def test_vietnamese_preference_does_not_contain_english_instruction(self):
        """Vietnamese preference should NOT include English language instruction.

        Validates: Requirements 1.1
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request()

        metadata = [
            ("x-language-preference", "vi"),
            ("x-interview-phase", "structured"),
            ("x-has-cv", "false"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["vi"] in system_prompt
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["en"] not in system_prompt

        llm_service.shutdown()


# --- Integration Tests: English Language Flow ---


class TestEnglishLanguageFlow:
    """Test that English language preference produces English-instructed prompts."""

    def test_english_preference_includes_english_instruction_in_system_prompt(self):
        """Full flow: English language metadata → system prompt has English instruction.

        Validates: Requirements 1.2, 7.2
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request()

        metadata = [
            ("x-language-preference", "en"),
            ("x-interview-phase", "structured"),
            ("x-has-cv", "true"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            result = servicer.GenerateQuestion(request, context)

        assert len(captured_payloads) == 1
        system_prompt = captured_payloads[0]["system"]
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["en"] in system_prompt
        assert result.question_text == "Tell me about your experience with distributed systems."

        llm_service.shutdown()

    def test_default_language_is_english_when_no_metadata(self):
        """When no language metadata provided, defaults to English.

        Validates: Requirements 7.2
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request()

        # No language-related metadata at all
        metadata = []
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["en"] in system_prompt

        llm_service.shutdown()


# --- Integration Tests: CV Presence Triggers cv_discovery Phase ---


class TestCVPresencePhaseResolution:
    """Test that CV presence triggers cv_discovery phase and no-CV triggers warm_up."""

    def test_has_cv_true_resolves_to_cv_discovery_phase(self):
        """has_cv=True + questions_asked=0 → phase resolves to cv_discovery.

        The system prompt should contain CV Discovery phase instructions.

        Validates: Requirements 3.1
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request(question_index=0)

        metadata = [
            ("x-language-preference", "en"),
            ("x-interview-phase", "cv_discovery"),
            ("x-has-cv", "true"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        # CV Discovery phase prompt should reference CV content
        assert "CV Discovery" in system_prompt or "cv" in system_prompt.lower()

        llm_service.shutdown()

    def test_has_cv_false_resolves_to_warm_up_phase(self):
        """has_cv=False + questions_asked=0 → phase resolves to warm_up.

        The system prompt should contain Warm-Up phase instructions.

        Validates: Requirements 4.1
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request(question_index=0)

        metadata = [
            ("x-language-preference", "en"),
            ("x-interview-phase", "warm_up"),
            ("x-has-cv", "false"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        # Warm-Up phase prompt should reference background/open-ended
        assert "Warm-Up" in system_prompt or "warm" in system_prompt.lower()

        llm_service.shutdown()

    def test_determine_phase_with_cv_starts_cv_discovery(self):
        """InterviewFlowManager.determine_phase routes to cv_discovery with has_cv=True.

        Validates: Requirements 3.1
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request(question_index=0)

        # has_cv=true, question_index=0 → flow manager returns cv_discovery
        metadata = [
            ("x-language-preference", "en"),
            ("x-interview-phase", "structured"),  # original phase
            ("x-has-cv", "true"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        # The system prompt should reflect cv_discovery (since flow manager
        # overrides to cv_discovery for has_cv=True, questions_asked=0)
        system_prompt = captured_payloads[0]["system"]
        assert "CV Discovery" in system_prompt or "CV" in system_prompt

        llm_service.shutdown()

    def test_determine_phase_without_cv_starts_warm_up(self):
        """InterviewFlowManager.determine_phase routes to warm_up with has_cv=False.

        Validates: Requirements 4.1
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request(question_index=0)

        # has_cv=false, question_index=0 → flow manager returns warm_up
        metadata = [
            ("x-language-preference", "vi"),
            ("x-interview-phase", "structured"),  # original phase
            ("x-has-cv", "false"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        # The phase should be warm_up, and prompt should reflect it
        assert "Warm-Up" in system_prompt or "warm" in system_prompt.lower()
        # Also verify Vietnamese instruction is present
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["vi"] in system_prompt

        llm_service.shutdown()


# --- Integration Tests: Phase Transitions ---


class TestPhaseTransitions:
    """Test phase transitions from discovery/warm-up to structured questioning."""

    def test_cv_discovery_transitions_to_structured_at_max_questions(self):
        """After max cv_discovery questions (>=4), phase transitions to structured.

        Validates: Requirements 7.5
        """
        servicer, llm_service = _create_servicer_with_llm()
        # question_index=4 means 4 questions already asked
        request = _make_question_request(question_index=4)

        metadata = [
            ("x-language-preference", "en"),
            ("x-interview-phase", "cv_discovery"),
            ("x-has-cv", "true"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        # At question_index=4, flow manager should transition to structured
        assert "Structured" in system_prompt or "structured" in system_prompt.lower()

        llm_service.shutdown()

    def test_warm_up_transitions_to_structured_at_max_questions(self):
        """After max warm_up questions (>=3), phase transitions to structured.

        Validates: Requirements 7.5
        """
        servicer, llm_service = _create_servicer_with_llm()
        # question_index=3 means 3 questions already asked
        request = _make_question_request(question_index=3)

        metadata = [
            ("x-language-preference", "vi"),
            ("x-interview-phase", "warm_up"),
            ("x-has-cv", "false"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        # At question_index=3, flow manager should transition warm_up to structured
        assert "Structured" in system_prompt or "structured" in system_prompt.lower()
        # Vietnamese instruction still present
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["vi"] in system_prompt

        llm_service.shutdown()

    def test_structured_phase_remains_structured(self):
        """Structured phase does not transition to another phase.

        Validates: Requirements 7.5
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request(question_index=5)

        metadata = [
            ("x-language-preference", "en"),
            ("x-interview-phase", "structured"),
            ("x-has-cv", "true"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        # Structured phase prompt should mention "Structured Questioning"
        assert "Structured" in system_prompt or "targeted" in system_prompt.lower()

        llm_service.shutdown()


# --- Integration Tests: Full Flow with Conversation History ---


class TestFullFlowWithHistory:
    """Test full flow from gRPC metadata through to LLM call with conversation history."""

    def test_conversation_history_propagates_to_llm_prompt(self):
        """Conversation history in gRPC metadata ends up in the system prompt.

        Validates: Requirements 7.2, 7.5
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request(question_index=1)

        history = json.dumps([
            {"role": "interviewer", "text": "Tell me about your Python experience."},
            {"role": "candidate", "text": "I have 5 years of Python experience building web services."},
        ])

        metadata = [
            ("x-language-preference", "en"),
            ("x-interview-phase", "cv_discovery"),
            ("x-has-cv", "true"),
            ("x-conversation-history", history),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]
        # Conversation history should appear in the phase context
        assert "Python experience" in system_prompt or "5 years" in system_prompt

        llm_service.shutdown()

    def test_full_flow_combines_language_phase_and_history(self):
        """Full integration: Vietnamese + cv_discovery + history → correct prompt.

        Validates: Requirements 1.1, 3.1, 7.2, 7.5
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request(question_index=1)

        history = json.dumps([
            {"role": "interviewer", "text": "Hãy kể về kinh nghiệm của bạn với Python."},
            {"role": "candidate", "text": "Tôi có 5 năm kinh nghiệm xây dựng hệ thống web."},
        ])

        metadata = [
            ("x-language-preference", "vi"),
            ("x-interview-phase", "cv_discovery"),
            ("x-has-cv", "true"),
            ("x-conversation-history", history),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            result = servicer.GenerateQuestion(request, context)

        system_prompt = captured_payloads[0]["system"]

        # Vietnamese language instruction present
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["vi"] in system_prompt
        # CV Discovery phase context present
        assert "CV Discovery" in system_prompt or "CV" in system_prompt
        # Conversation history referenced
        assert "kinh nghiệm" in system_prompt or "5 năm" in system_prompt
        # Valid question returned
        assert result.question_id
        assert result.question_text

        llm_service.shutdown()

    def test_malformed_conversation_history_does_not_crash(self):
        """Malformed conversation history metadata is handled gracefully.

        Validates: Requirements 7.2
        """
        servicer, llm_service = _create_servicer_with_llm()
        request = _make_question_request(question_index=0)

        metadata = [
            ("x-language-preference", "en"),
            ("x-interview-phase", "structured"),
            ("x-has-cv", "false"),
            ("x-conversation-history", "not-valid-json{{{"),
        ]
        context = _make_mock_grpc_context(metadata)

        captured_payloads = []

        def capture_post(*args, **kwargs):
            captured_payloads.append(kwargs.get("json", {}))
            return _mock_ollama_response(SAMPLE_LLM_RESPONSE)

        with patch.object(llm_service._client, "post", side_effect=capture_post):
            result = servicer.GenerateQuestion(request, context)

        # Should still produce a valid response despite malformed history
        assert result.question_id
        assert result.question_text
        # English instruction should still be present
        system_prompt = captured_payloads[0]["system"]
        assert LANGUAGE_SYSTEM_INSTRUCTIONS["en"] in system_prompt

        llm_service.shutdown()
