"""AI Service gRPC servicer implementation.

Implements all RPC methods defined in ai_service.proto with stub responses.
Each method delegates to the appropriate internal service from the ServiceRegistry
when available, falling back to placeholder responses for initial development.
"""

from __future__ import annotations

import json
import logging
import uuid
from typing import TYPE_CHECKING, Iterator

import grpc

# Import generated protobuf stubs (path configured via generated_imports)
import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
import ai_service_pb2_grpc as pb2_grpc

from interview.flow_manager import ConversationEntry, InterviewFlowManager

if TYPE_CHECKING:
    from infrastructure.service_registry import ServiceRegistry

logger = logging.getLogger(__name__)

# gRPC metadata header keys for bilingual interview flow
METADATA_LANGUAGE_PREFERENCE = "x-language-preference"
METADATA_INTERVIEW_PHASE = "x-interview-phase"
METADATA_HAS_CV = "x-has-cv"
METADATA_CONVERSATION_HISTORY = "x-conversation-history"

# Default values when metadata is not provided
DEFAULT_LANGUAGE_PREFERENCE = "en"
DEFAULT_INTERVIEW_PHASE = "structured"
DEFAULT_HAS_CV = False


def _extract_metadata_value(context: grpc.ServicerContext, key: str) -> str | None:
    """Extract a single metadata value from gRPC context.

    Args:
        context: The gRPC servicer context containing invocation metadata.
        key: The metadata header key to look up.

    Returns:
        The metadata value string, or None if not found.
    """
    metadata = context.invocation_metadata()
    if metadata is None:
        return None
    for k, v in metadata:
        if k == key:
            return v
    return None


def _extract_bilingual_metadata(context: grpc.ServicerContext) -> dict:
    """Extract bilingual interview flow metadata from gRPC context.

    Extracts language_preference, interview_phase, has_cv, and
    conversation_history from gRPC metadata headers. Falls back to
    defaults when headers are not present.

    Args:
        context: The gRPC servicer context.

    Returns:
        A dict with keys: language_preference, interview_phase, has_cv,
        conversation_history.
    """
    language_preference = (
        _extract_metadata_value(context, METADATA_LANGUAGE_PREFERENCE)
        or DEFAULT_LANGUAGE_PREFERENCE
    )

    interview_phase = (
        _extract_metadata_value(context, METADATA_INTERVIEW_PHASE)
        or DEFAULT_INTERVIEW_PHASE
    )

    has_cv_raw = _extract_metadata_value(context, METADATA_HAS_CV)
    has_cv = has_cv_raw.lower() in ("true", "1", "yes") if has_cv_raw else DEFAULT_HAS_CV

    # Conversation history is passed as JSON-encoded array
    conversation_history: list[ConversationEntry] = []
    history_raw = _extract_metadata_value(context, METADATA_CONVERSATION_HISTORY)
    if history_raw:
        try:
            history_data = json.loads(history_raw)
            if isinstance(history_data, list):
                for entry in history_data:
                    if isinstance(entry, dict) and "role" in entry and "text" in entry:
                        conversation_history.append(
                            ConversationEntry(role=entry["role"], text=entry["text"])
                        )
        except (json.JSONDecodeError, TypeError):
            logger.warning("Failed to parse conversation history from metadata")

    return {
        "language_preference": language_preference,
        "interview_phase": interview_phase,
        "has_cv": has_cv,
        "conversation_history": conversation_history,
    }


class AIServiceServicer(pb2_grpc.AIServiceServicer):
    """gRPC servicer implementing all AI Service RPC methods.

    Uses ServiceRegistry for dependency injection. When actual service
    implementations are not yet available, returns placeholder responses.

    Extracts bilingual interview flow metadata (language_preference,
    interview_phase, has_cv, conversation_history) from gRPC headers
    and routes requests through InterviewFlowManager before calling
    LLMService for phase-aware, language-aware responses.
    """

    def __init__(self, registry: ServiceRegistry) -> None:
        self._registry = registry
        self._flow_manager = InterviewFlowManager()

    def GenerateQuestion(
        self,
        request: pb2.QuestionRequest,
        context: grpc.ServicerContext,
    ) -> pb2.QuestionResponse:
        """Generate a contextually relevant interview question.

        Extracts bilingual metadata from gRPC headers, routes through
        InterviewFlowManager for phase determination, then delegates
        to LLMService with language and phase parameters.
        """
        logger.info(
            f"GenerateQuestion called: session_id={request.session_id}, "
            f"question_index={request.question_index}"
        )

        # Extract bilingual flow metadata from gRPC headers
        metadata = _extract_bilingual_metadata(context)
        language_preference = metadata["language_preference"]
        interview_phase = metadata["interview_phase"]
        has_cv = metadata["has_cv"]
        conversation_history = metadata["conversation_history"]

        # Use InterviewFlowManager to determine/confirm the appropriate phase
        determined_phase = self._flow_manager.determine_phase(
            has_cv=has_cv,
            questions_asked=request.question_index,
            current_phase=interview_phase,
            skip_requested=False,
        )

        logger.info(
            f"GenerateQuestion flow: language={language_preference}, "
            f"requested_phase={interview_phase}, determined_phase={determined_phase}, "
            f"has_cv={has_cv}, history_len={len(conversation_history)}"
        )

        llm_service = self._registry.llm_service
        if llm_service is not None:
            return llm_service.generate_question(
                request,
                language_preference=language_preference,
                interview_phase=determined_phase,
                conversation_history=conversation_history,
            )

        # Stub response
        return pb2.QuestionResponse(
            question_id=str(uuid.uuid4()),
            question_text="Tell me about your experience with the technologies listed in the job description.",
            topic="technical_experience",
            difficulty_level="medium",
        )

    def EvaluateAnswer(
        self,
        request: pb2.EvaluationRequest,
        context: grpc.ServicerContext,
    ) -> pb2.EvaluationResponse:
        """Evaluate a candidate's answer and return structured feedback.

        Extracts language_preference from gRPC metadata to ensure evaluation
        feedback is generated in the candidate's chosen language.
        """
        logger.info(
            f"EvaluateAnswer called: session_id={request.session_id}, "
            f"question_id={request.question_id}"
        )

        # Extract bilingual flow metadata
        metadata = _extract_bilingual_metadata(context)
        language_preference = metadata["language_preference"]

        logger.info(
            f"EvaluateAnswer flow: language={language_preference}"
        )

        llm_service = self._registry.llm_service
        if llm_service is not None:
            return llm_service.evaluate_answer(
                request,
                language_preference=language_preference,
            )

        # Stub response
        return pb2.EvaluationResponse(
            score=7.5,
            strengths=["Clear communication", "Relevant examples provided"],
            weaknesses=["Could provide more technical depth"],
            improvement_suggestions=["Include specific metrics or outcomes"],
            follow_up_suggestion="Can you elaborate on the technical challenges you faced?",
        )

    def StreamAudio(
        self,
        request_iterator: Iterator[pb2.AudioChunk],
        context: grpc.ServicerContext,
    ) -> Iterator[pb2.AudioResult]:
        """Bidirectional streaming for real-time audio processing.

        Accepts audio chunks, returns transcription results, flow control signals,
        and audio assembly results. Delegates to TranscriptionService, FlowController,
        and AudioAssemblerService when available.
        """
        logger.info("StreamAudio stream opened")

        transcription_service = self._registry.transcription_service
        flow_controller = self._registry.flow_controller

        if transcription_service is not None:
            yield from transcription_service.process_stream(request_iterator, context)
            return

        # Stub implementation: echo back a transcription result for each chunk
        for chunk in request_iterator:
            if context.is_active():
                # Send a READY flow control signal
                yield pb2.AudioResult(
                    flow_control=pb2.FlowControlSignal(
                        signal=pb2.READY,
                    )
                )

                # Send a placeholder transcription for each chunk received
                if chunk.is_final:
                    yield pb2.AudioResult(
                        transcription=pb2.TranscriptionResult(
                            text="[Transcription placeholder - audio processing not yet implemented]",
                            is_final=True,
                        )
                    )
                else:
                    yield pb2.AudioResult(
                        transcription=pb2.TranscriptionResult(
                            text="[partial]...",
                            is_final=False,
                        )
                    )

        logger.info("StreamAudio stream closed")

    def GenerateTTS(
        self,
        request: pb2.TTSRequest,
        context: grpc.ServicerContext,
    ) -> Iterator[pb2.AudioChunk]:
        """Server-streaming TTS: convert text to audio chunks.

        Delegates to TTSService when available, otherwise returns placeholder chunks.
        """
        logger.info(
            f"GenerateTTS called: session_id={request.session_id}, "
            f"text_length={len(request.text)}"
        )

        tts_service = self._registry.tts_service
        if tts_service is not None:
            yield from tts_service.generate(request)
            return

        # Stub: return a single empty audio chunk as placeholder
        yield pb2.AudioChunk(
            data=b"\x00" * 1024,  # 1KB of silence as placeholder
            session_id=request.session_id,
            sequence_number=0,
            is_final=True,
        )

    def GenerateSessionSummary(
        self,
        request: pb2.SessionSummaryRequest,
        context: grpc.ServicerContext,
    ) -> pb2.SessionSummaryResponse:
        """Generate a comprehensive session summary.

        Extracts language_preference from gRPC metadata to ensure the
        summary is generated in the candidate's chosen language.
        """
        logger.info(
            f"GenerateSessionSummary called: session_id={request.session_id}, "
            f"num_questions={len(request.questions_and_answers)}"
        )

        # Extract bilingual flow metadata
        metadata = _extract_bilingual_metadata(context)
        language_preference = metadata["language_preference"]

        logger.info(
            f"GenerateSessionSummary flow: language={language_preference}"
        )

        llm_service = self._registry.llm_service
        if llm_service is not None:
            return llm_service.generate_session_summary(
                request,
                language_preference=language_preference,
            )

        # Calculate average score from Q&A pairs
        scores = [qa.score for qa in request.questions_and_answers if qa.score > 0]
        avg_score = sum(scores) / len(scores) if scores else 5.0

        # Stub response
        return pb2.SessionSummaryResponse(
            session_id=request.session_id,
            overall_score=avg_score,
            performance_rating="good" if avg_score >= 7.0 else "average",
            summary_text="Session summary placeholder - LLM integration pending.",
            strengths=["Engaged throughout the session"],
            areas_for_improvement=["Provide more specific examples"],
            recommendations=["Practice STAR method for behavioral questions"],
        )
