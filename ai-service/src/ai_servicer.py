"""AI Service gRPC servicer implementation.

Implements all RPC methods defined in ai_service.proto with stub responses.
Each method delegates to the appropriate internal service from the ServiceRegistry
when available, falling back to placeholder responses for initial development.
"""

from __future__ import annotations

import json
import logging
import threading
import time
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
METADATA_STT_HOTWORDS = "x-stt-hotwords"
METADATA_QUESTION_ID = "x-question-id"

# Default values when metadata is not provided
DEFAULT_LANGUAGE_PREFERENCE = "en"
DEFAULT_INTERVIEW_PHASE = "structured"
DEFAULT_HAS_CV = False
ASSEMBLY_LOCK_TTL_SECONDS = 900.0
ASSEMBLY_MIN_CONTAINER_BYTES = 10 * 1024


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


class StreamAudioAssemblerGuard:
    """Idempotency + ghost-audio guard for stream-finalized assembly."""

    def __init__(
        self,
        *,
        lock_ttl_seconds: float = ASSEMBLY_LOCK_TTL_SECONDS,
        min_container_bytes: int = ASSEMBLY_MIN_CONTAINER_BYTES,
    ) -> None:
        self._lock_ttl_seconds = lock_ttl_seconds
        self._min_container_bytes = min_container_bytes
        self._processed_locks: dict[str, float] = {}
        self._lock = threading.Lock()

    def _compact_expired(self, now: float) -> None:
        expired = [k for k, exp in self._processed_locks.items() if exp <= now]
        for key in expired:
            self._processed_locks.pop(key, None)

    def safe_finalize_assembly(self, audio_assembler, assembly_state):
        container_bytes = int(getattr(assembly_state, "total_bytes_written", 0) or 0)
        if container_bytes < self._min_container_bytes:
            logger.warning(
                "[Assembler Guard] Dropped ghost audio bytes=%d session=%s question=%s",
                container_bytes,
                assembly_state.session_id,
                assembly_state.question_id,
            )
            return None

        lock_key = f"{assembly_state.session_id}:{assembly_state.question_id}"
        now = time.monotonic()
        with self._lock:
            self._compact_expired(now)
            if lock_key in self._processed_locks:
                logger.warning(
                    "[Assembler Guard] Blocked duplicate assembly session=%s question=%s",
                    assembly_state.session_id,
                    assembly_state.question_id,
                )
                return None
            self._processed_locks[lock_key] = now + self._lock_ttl_seconds

        try:
            return audio_assembler.finish_assembly(assembly_state)
        except Exception:
            with self._lock:
                self._processed_locks.pop(lock_key, None)
            raise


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
        self._assembly_guard = StreamAudioAssemblerGuard()
        self._turn_counter_lock = threading.Lock()
        self._turn_counter_by_session: dict[str, int] = {}
        # Soft integrity: last turn flagged as scripted reading (verbal nudge once).
        self._scripted_lock = threading.Lock()
        self._last_turn_scripted: dict[str, bool] = {}

    def _set_last_turn_scripted(self, session_id: str, is_scripted: bool) -> None:
        if not session_id:
            return
        with self._scripted_lock:
            if is_scripted:
                self._last_turn_scripted[session_id] = True
            else:
                self._last_turn_scripted.pop(session_id, None)

    def _consume_last_turn_scripted(self, session_id: str) -> bool:
        if not session_id:
            return False
        with self._scripted_lock:
            return bool(self._last_turn_scripted.pop(session_id, False))

    def _clear_session_ephemera(self, session_id: str) -> None:
        """Drop in-memory session maps (nudge flag + turn counter) on session end."""
        if not session_id:
            return
        with self._scripted_lock:
            self._last_turn_scripted.pop(session_id, None)
        with self._turn_counter_lock:
            self._turn_counter_by_session.pop(session_id, None)

    def _next_turn_id(self, session_id: str) -> str:
        """Allocate MinIO question_id; first turn is always ``greeting``."""
        with self._turn_counter_lock:
            next_value = self._turn_counter_by_session.get(session_id, 0) + 1
            self._turn_counter_by_session[session_id] = next_value
        if next_value == 1:
            return "greeting"
        return str(next_value - 1)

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
            f"question_index={request.question_index}, "
            f"is_greeting={getattr(request, 'is_greeting', False)}"
        )

        # Extract bilingual flow metadata from gRPC headers
        metadata = _extract_bilingual_metadata(context)
        language_preference = metadata["language_preference"]
        interview_phase = metadata["interview_phase"]
        has_cv = metadata["has_cv"]
        conversation_history = metadata["conversation_history"]

        llm_service = self._registry.llm_service

        # Greeting turn: skip flow manager / technical question generation
        if getattr(request, "is_greeting", False):
            if llm_service is not None:
                return llm_service.generate_greeting(
                    request,
                    language_preference=language_preference,
                )
            fallback = (
                "Xin chào và chào mừng bạn đến buổi phỏng vấn trên TalentLens. "
                "Tôi là AI Proctor. Khi bạn sẵn sàng, hãy nhấn nút Tôi đã sẵn sàng."
                if language_preference == "vi"
                else
                "Hello, and welcome to your TalentLens interview. "
                "I'm your AI Proctor. When you're ready, please click I'm ready."
            )
            return pb2.QuestionResponse(
                question_id=str(uuid.uuid4()),
                question_text=fallback,
                topic="greeting",
                difficulty_level="none",
            )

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

    def RouteNextTurn(
        self,
        request: pb2.RouteNextTurnRequest,
        context: grpc.ServicerContext,
    ) -> pb2.RouteNextTurnResponse:
        """Live HR router: encourage | clarify | next (no scoring)."""
        logger.info(
            "RouteNextTurn called: session_id=%s language=%s answer_len=%d "
            "encourage=%d clarify=%d",
            request.session_id,
            request.language_preference,
            len(request.answer_text or ""),
            request.encourage_count,
            request.clarify_count,
        )
        llm_service = self._registry.llm_service
        if llm_service is not None:
            scripted_nudge = self._consume_last_turn_scripted(request.session_id)
            return llm_service.route_next_turn(
                request,
                scripted_reading_nudge=scripted_nudge,
            )

        lang = (
            request.language_preference
            if request.language_preference in ("en", "vi")
            else "en"
        )
        from interview.llm_service import ROUTE_FALLBACK_SPOKEN

        return pb2.RouteNextTurnResponse(
            action="next",
            spoken_text=ROUTE_FALLBACK_SPOKEN[lang],
            reason="stub_no_llm",
        )

    def StreamAudio(
        self,
        request_iterator: Iterator[pb2.AudioChunk],
        context: grpc.ServicerContext,
    ) -> Iterator[pb2.AudioResult]:
        """Bidirectional streaming for real-time audio processing.

        Wires TranscriptionService (streaming STT) + FlowController + AudioAssembler.
        Emits READY first for low perceived latency, then partial/final transcripts.
        """
        # Session language preference hard-locks STT when STT_FORCE_LANGUAGE=true
        # (default). Without a hint the engine may still auto-detect vi/en.
        language_hint = _extract_metadata_value(context, METADATA_LANGUAGE_PREFERENCE)
        hotwords_raw = _extract_metadata_value(context, METADATA_STT_HOTWORDS) or ""
        hotwords = [part.strip() for part in hotwords_raw.split(",") if part.strip()]
        logger.info(
            "StreamAudio stream opened (language=%s hotwords=%s)",
            language_hint,
            hotwords,
        )

        transcription_service = self._registry.transcription_service
        flow_controller = self._registry.flow_controller
        audio_assembler = self._registry.audio_assembler_service

        if transcription_service is None:
            yield from self._stream_audio_stub(request_iterator, context)
            return

        # Low-latency: tell client it is safe to stream immediately
        yield pb2.AudioResult(
            flow_control=pb2.FlowControlSignal(signal=pb2.READY),
        )

        assembly_state = None
        metadata_question_id = _extract_metadata_value(context, METADATA_QUESTION_ID)
        cadence_out: dict = {}

        def _wrapped_chunks():
            nonlocal assembly_state
            for chunk in request_iterator:
                if not context.is_active():
                    break

                if audio_assembler is not None and chunk.session_id:
                    try:
                        if assembly_state is None:
                            assembly_question_id = (
                                metadata_question_id
                                if metadata_question_id
                                else self._next_turn_id(chunk.session_id)
                            )
                            assembly_state = audio_assembler.begin_assembly(
                                session_id=chunk.session_id,
                                question_id=assembly_question_id,
                                user_id="stream",
                            )
                        if chunk.data:
                            assembly_state = audio_assembler.append_chunk(
                                assembly_state, chunk.data
                            )
                    except Exception as exc:  # noqa: BLE001
                        logger.warning(f"Audio assembly error: {exc}")

                if flow_controller is not None:
                    try:
                        # Prefer READY; WAIT only if controller exposes backpressure
                        should_wait = False
                        if hasattr(flow_controller, "should_wait"):
                            should_wait = bool(flow_controller.should_wait())
                        if should_wait:
                            # Caller yields WAIT outside via side channel — skip here
                            pass
                    except Exception:  # noqa: BLE001
                        pass

                yield chunk

        yield from transcription_service.process_stream(
            _wrapped_chunks(),
            context,
            language_hint=language_hint,
            hotwords=hotwords,
            cadence_out=cadence_out,
        )

        # Attach cadence to assembly state for Kafka, but only set the verbal
        # nudge flag after a successful assembly + Kafka publish (Medium #4).
        if cadence_out and assembly_state is not None:
            assembly_state.cadence = dict(cadence_out)

        if audio_assembler is not None and assembly_state is not None:
            try:
                result = self._assembly_guard.safe_finalize_assembly(
                    audio_assembler=audio_assembler,
                    assembly_state=assembly_state,
                )
                if result is None:
                    logger.warning(
                        "[Cadence Gate] Skipped verbal nudge — invalid/ghost "
                        "audio assembly session=%s question=%s bytes=%d",
                        assembly_state.session_id,
                        assembly_state.question_id,
                        int(getattr(assembly_state, "total_bytes_written", 0)),
                    )
                    logger.info("StreamAudio stream closed")
                    return
                if cadence_out:
                    if getattr(result, "kafka_published", False):
                        is_scripted = bool(cadence_out.get("is_scripted_flag"))
                        self._set_last_turn_scripted(result.session_id, is_scripted)
                        logger.info(
                            "[Cadence Gate] Set last_turn_scripted=%s session=%s wpm=%s",
                            is_scripted,
                            result.session_id,
                            cadence_out.get("wpm"),
                        )
                    else:
                        logger.error(
                            "[Assembly Publish] Kafka publish failed for %s. "
                            "Skipping verbal nudge to keep UX sync with DB.",
                            assembly_state.question_id,
                        )
                yield pb2.AudioResult(
                    assembly=pb2.AudioAssemblyResult(
                        session_id=result.session_id,
                        question_id=result.question_id,
                        minio_path=result.minio_path or "",
                        duration_ms=int(getattr(result, "duration_ms", 0) or 0),
                        file_size_bytes=int(
                            getattr(result, "file_size_bytes", 0) or 0
                        ),
                    )
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(f"Audio assembly finalize failed: {exc}")

        logger.info("StreamAudio stream closed")

    def _stream_audio_stub(
        self,
        request_iterator: Iterator[pb2.AudioChunk],
        context: grpc.ServicerContext,
    ) -> Iterator[pb2.AudioResult]:
        for chunk in request_iterator:
            if not context.is_active():
                break
            yield pb2.AudioResult(
                flow_control=pb2.FlowControlSignal(signal=pb2.READY),
            )
            if chunk.is_final:
                yield pb2.AudioResult(
                    transcription=pb2.TranscriptionResult(
                        text="[Transcription unavailable — engine missing]",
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
            try:
                yield from tts_service.generate(request)
                return
            except Exception as exc:  # noqa: BLE001
                # Fail closed — clients should fall back to text-first UI
                logger.warning(f"TTS unavailable: {exc}")
                context.set_code(grpc.StatusCode.FAILED_PRECONDITION)
                context.set_details("TTS disabled or unavailable")
                return

        context.set_code(grpc.StatusCode.FAILED_PRECONDITION)
        context.set_details("TTS service not registered")
        return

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
            response = llm_service.generate_session_summary(
                request,
                language_preference=language_preference,
            )
            self._clear_session_ephemera(request.session_id)
            return response

        # Calculate average score from Q&A pairs
        scores = [qa.score for qa in request.questions_and_answers if qa.score > 0]
        avg_score = sum(scores) / len(scores) if scores else 5.0

        # Stub response
        self._clear_session_ephemera(request.session_id)
        return pb2.SessionSummaryResponse(
            session_id=request.session_id,
            overall_score=avg_score,
            performance_rating="good" if avg_score >= 7.0 else "average",
            summary_text="Session summary placeholder - LLM integration pending.",
            strengths=["Engaged throughout the session"],
            areas_for_improvement=["Provide more specific examples"],
            recommendations=["Practice STAR method for behavioral questions"],
        )
