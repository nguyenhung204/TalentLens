"""AI Service gRPC servicer implementation.

Implements the RPC methods defined in ai_service.proto. Each method delegates
to the appropriate internal service from the ServiceRegistry when available,
falling back to placeholder responses for development. Transport helpers
(metadata, budgets, status mapping, session maps, mail RPCs, TTS persistence)
live in :mod:`servicer_support`.
"""

from __future__ import annotations

import logging
import threading
import uuid
from typing import TYPE_CHECKING, Iterator

import grpc

# Import generated protobuf stubs (path configured via generated_imports)
import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
import ai_service_pb2_grpc as pb2_grpc

from interview.flow_manager import InterviewFlowManager
from audio.recording import (
    StreamAudioAssemblerGuard,
    iter_stream_audio,
)
from mail_ai import MailAICapabilities
from cv_analysis.llm_client import LANE_EVAL, LANE_LIVE
from servicer_support.llm_status import llm_failures_as_grpc_status
from servicer_support.mail_rpcs import MailRpcsMixin
from servicer_support.translate_rpcs import TranslateRpcsMixin
from report_translation import ReportTranslator
from servicer_support.rpc_context import (
    DEFAULT_HAS_CV,
    DEFAULT_INTERVIEW_PHASE,
    DEFAULT_LANGUAGE_PREFERENCE,
    METADATA_CONVERSATION_HISTORY,
    METADATA_HAS_CV,
    METADATA_INTERVIEW_PHASE,
    METADATA_LANGUAGE_PREFERENCE,
    METADATA_QUESTION_ID,
    METADATA_STT_HOTWORDS,
    METADATA_TURN_ID,
)
from servicer_support.rpc_context import extract_bilingual_metadata as _extract_bilingual_metadata
from servicer_support.rpc_context import extract_metadata_value as _extract_metadata_value
from servicer_support.rpc_context import rpc_cancelled as _rpc_cancelled
from servicer_support.rpc_context import rpc_llm_budget as _rpc_llm_budget
from servicer_support.session_state import ExpiringSessionMap as _ExpiringSessionMap
from servicer_support.session_state import new_session_map
from servicer_support.stream_limit import StreamSlotLimiter, stt_max_streams
from servicer_support.tts_persistence import (
    TTSPersistenceExecutor,
    persist_tts_clip_best_effort,
)

if TYPE_CHECKING:
    from infrastructure.service_registry import ServiceRegistry

logger = logging.getLogger(__name__)

# Re-exported for existing import paths (tests, server docs).
__all__ = [
    "AIServiceServicer",
    "DEFAULT_HAS_CV",
    "DEFAULT_INTERVIEW_PHASE",
    "DEFAULT_LANGUAGE_PREFERENCE",
    "METADATA_CONVERSATION_HISTORY",
    "METADATA_HAS_CV",
    "METADATA_INTERVIEW_PHASE",
    "METADATA_LANGUAGE_PREFERENCE",
    "METADATA_QUESTION_ID",
    "METADATA_STT_HOTWORDS",
    "METADATA_TURN_ID",
    "_ExpiringSessionMap",
    "_extract_bilingual_metadata",
    "_extract_metadata_value",
    "_rpc_cancelled",
    "_rpc_llm_budget",
]


class AIServiceServicer(MailRpcsMixin, TranslateRpcsMixin, pb2_grpc.AIServiceServicer):
    """gRPC servicer implementing all AI Service RPC methods.

    Extracts bilingual interview flow metadata (language_preference,
    interview_phase, has_cv, conversation_history) from gRPC headers and
    routes requests through InterviewFlowManager before calling LLMService.
    LLM failures surface as DEADLINE_EXCEEDED / RESOURCE_EXHAUSTED /
    UNAVAILABLE (never UNKNOWN) so callers retry instead of failing hard.
    """

    def __init__(self, registry: ServiceRegistry) -> None:
        self._registry = registry
        llm_service = registry.llm_service
        # The existing interview LLM client is adapted at the boundary; no Mail
        # capability reaches into a provider SDK or persistence layer.
        self._mail_ai = MailAICapabilities(
            getattr(llm_service, "_llm_client", None) if llm_service is not None else None
        )
        self._report_translator = ReportTranslator(
            getattr(llm_service, "_llm_client", None) if llm_service is not None else None
        )
        self._flow_manager = InterviewFlowManager()
        self._assembly_guard = StreamAudioAssemblerGuard()
        self._turn_counter_lock = threading.Lock()
        self._turn_counter_by_session = new_session_map()
        # Soft integrity: last turn flagged as scripted reading (verbal nudge once).
        self._scripted_lock = threading.Lock()
        self._last_turn_scripted = new_session_map()
        self._tts_persistence = TTSPersistenceExecutor(self._persist_tts_best_effort)
        # STT_MAX_STREAMS (0 = unlimited): refuse extra StreamAudio up front.
        self._stream_slots = StreamSlotLimiter(stt_max_streams())

    def shutdown(self) -> None:
        """Drain background work (TTS clip persistence) after ``server.stop``."""
        self._tts_persistence.shutdown(wait=True)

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
        """Generate a contextually relevant interview question (or the greeting)."""
        logger.info(
            f"GenerateQuestion called: session_id={request.session_id}, "
            f"question_index={request.question_index}, "
            f"is_greeting={getattr(request, 'is_greeting', False)}"
        )
        metadata = _extract_bilingual_metadata(context)
        language_preference = metadata["language_preference"]
        interview_phase = metadata["interview_phase"]
        has_cv = metadata["has_cv"]
        conversation_history = metadata["conversation_history"]

        llm_service = self._registry.llm_service

        # Greeting turn: skip flow manager / technical question generation
        if getattr(request, "is_greeting", False):
            if llm_service is not None and not _rpc_cancelled(context):
                with llm_failures_as_grpc_status(context, "GenerateQuestion"):
                    with _rpc_llm_budget(context, lane=LANE_LIVE, tag="GenerateQuestion", req=request):
                        return llm_service.generate_greeting(
                            request,
                            language_preference=language_preference,
                        )
            from interview.question_gen import GREETING_STUB, session_language

            fallback = GREETING_STUB[session_language(language_preference)]
            return pb2.QuestionResponse(
                question_id=str(uuid.uuid4()),
                question_text=fallback,
                topic="greeting",
                difficulty_level="none",
            )

        # HR-prescribed bank question: skip LLM, extract expected_concepts only.
        prescribed = (getattr(request, "prescribed_question_text", None) or "").strip()
        if prescribed:
            from interview.context_budget import (
                enforce_single_question,
                extract_expected_concepts,
            )

            prescribed = enforce_single_question(prescribed)
            concepts = extract_expected_concepts(
                getattr(request, "expected_answer", None) or ""
            )
            source = (getattr(request, "question_source", None) or "").strip() or "campaign"
            logger.info(
                "GenerateQuestion prescribed bank: session_id=%s concepts=%d",
                request.session_id,
                len(concepts),
            )
            return pb2.QuestionResponse(
                question_id=str(uuid.uuid4()),
                question_text=prescribed,
                topic=source,
                difficulty_level="medium",
                expected_concepts=concepts,
            )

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
            with llm_failures_as_grpc_status(context, "GenerateQuestion"):
                with _rpc_llm_budget(context, lane=LANE_LIVE, tag="GenerateQuestion", req=request):
                    return llm_service.generate_question(
                        request,
                        language_preference=language_preference,
                        interview_phase=determined_phase,
                        conversation_history=conversation_history,
                    )

        # Stub response — follows the session language (no English in a VI session).
        from interview.question_gen import STUB_QUESTION_TEXT, session_language

        return pb2.QuestionResponse(
            question_id=str(uuid.uuid4()),
            question_text=STUB_QUESTION_TEXT[session_language(language_preference)],
            topic="technical_experience",
            difficulty_level="medium",
        )

    def EvaluateAnswer(
        self,
        request: pb2.EvaluationRequest,
        context: grpc.ServicerContext,
    ) -> pb2.EvaluationResponse:
        """Evaluate a candidate's answer (feedback in the candidate's language)."""
        logger.info(
            f"EvaluateAnswer called: session_id={request.session_id}, "
            f"question_id={request.question_id}"
        )
        language_preference = _extract_bilingual_metadata(context)["language_preference"]
        logger.info(f"EvaluateAnswer flow: language={language_preference}")

        llm_service = self._registry.llm_service
        if llm_service is not None:
            with llm_failures_as_grpc_status(context, "EvaluateAnswer"):
                with _rpc_llm_budget(context, lane=LANE_EVAL, tag="EvaluateAnswer", req=request):
                    return llm_service.evaluate_answer(
                        request,
                        language_preference=language_preference,
                    )

        # Stub response — feedback in the session language.
        from interview.question_gen import STUB_EVALUATION, session_language

        return pb2.EvaluationResponse(
            score=7.5, **STUB_EVALUATION[session_language(language_preference)]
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
            with llm_failures_as_grpc_status(context, "RouteNextTurn"):
                with _rpc_llm_budget(context, lane=LANE_LIVE, tag="RouteNextTurn", req=request):
                    return llm_service.route_next_turn(
                        request,
                        scripted_reading_nudge=scripted_nudge,
                    )

        lang = (
            request.language_preference
            if request.language_preference in ("en", "vi")
            else "en"
        )
        from interview.turn_routing import route_next_turn_fallback

        return route_next_turn_fallback(lang, reason="stub_no_llm")

    def StreamAudio(
        self,
        request_iterator: Iterator[pb2.AudioChunk],
        context: grpc.ServicerContext,
    ) -> Iterator[pb2.AudioResult]:
        """Bidirectional streaming for real-time audio processing.

        Wires TranscriptionService (streaming STT) + FlowController + AudioAssembler.
        Emits READY first for low perceived latency, then partial/final transcripts.
        """
        if not self._stream_slots.try_acquire():
            logger.warning(
                "StreamAudio refused: %d active streams >= STT_MAX_STREAMS=%d",
                self._stream_slots.active,
                self._stream_slots.limit,
            )
            context.abort(
                grpc.StatusCode.RESOURCE_EXHAUSTED,
                "STT stream capacity reached; retry shortly",
            )
            return
        try:
            language_hint = _extract_metadata_value(context, METADATA_LANGUAGE_PREFERENCE)
            hotwords_raw = _extract_metadata_value(context, METADATA_STT_HOTWORDS) or ""
            hotwords = [part.strip() for part in hotwords_raw.split(",") if part.strip()]
            yield from iter_stream_audio(
                request_iterator=request_iterator,
                context=context,
                transcription_service=self._registry.transcription_service,
                flow_controller=self._registry.flow_controller,
                audio_assembler=self._registry.audio_assembler_service,
                assembly_guard=self._assembly_guard,
                language_hint=language_hint,
                hotwords=hotwords,
                metadata_question_id=_extract_metadata_value(context, METADATA_QUESTION_ID),
                metadata_turn_id=_extract_metadata_value(context, METADATA_TURN_ID),
                next_turn_id=self._next_turn_id,
                set_last_turn_scripted=self._set_last_turn_scripted,
                stub_stream=self._stream_audio_stub,
            )
        finally:
            self._stream_slots.release()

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

        Live stream first; best-effort persist WAV + interview_media(tts) for
        offline PiP amix. Persistence failures never break the live interview.
        """
        logger.info(
            f"GenerateTTS called: session_id={request.session_id}, "
            f"text_length={len(request.text)}, "
            f"question_id={getattr(request, 'question_id', '')}, "
            f"tts_start_ms={getattr(request, 'tts_start_ms', 0)}"
        )

        tts_service = self._registry.tts_service
        if tts_service is not None:
            try:
                buffered: list[bytes] = []
                for chunk in tts_service.generate(request):
                    try:
                        buffered.append(bytes(chunk.data))
                    except Exception:  # noqa: BLE001
                        pass
                    yield chunk
                # Persist off the gRPC stream thread (bounded pool) so MinIO/DB
                # latency does not delay client onEnd / next turn.
                self._tts_persistence.submit(request, buffered)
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

    def _persist_tts_best_effort(
        self,
        request: pb2.TTSRequest,
        chunks: list[bytes],
    ) -> None:
        """Upload TTS WAV + DB row; log Warning on failure (never raise)."""
        persist_tts_clip_best_effort(self._registry, request, chunks)

    def EvaluateSession(
        self,
        request: pb2.SessionEvaluationRequest,
        context: grpc.ServicerContext,
    ) -> pb2.SessionEvaluationResponse:
        """Holistic post-session Evidence Hunter evaluation."""
        logger.info(
            "EvaluateSession called: session_id=%s turns=%d",
            request.session_id,
            len(request.turns),
        )
        language_preference = _extract_bilingual_metadata(context)["language_preference"]
        llm_service = self._registry.llm_service
        if llm_service is not None:
            with llm_failures_as_grpc_status(context, "EvaluateSession"):
                with _rpc_llm_budget(context, lane=LANE_EVAL, tag="EvaluateSession", req=request):
                    return llm_service.evaluate_session(
                        request,
                        language_preference=language_preference,
                    )
        from interview.question_gen import STUB_SESSION_EVALUATION_SUMMARY, session_language

        # No LLM: no invented score; band for 0 + explicit human-review marker.
        return pb2.SessionEvaluationResponse(
            overall_score=0.0,
            performance_rating="poor",
            summary_text=STUB_SESSION_EVALUATION_SUMMARY[session_language(language_preference)],
        )

    def GenerateSessionSummary(
        self,
        request: pb2.SessionSummaryRequest,
        context: grpc.ServicerContext,
    ) -> pb2.SessionSummaryResponse:
        """Generate a comprehensive session summary (in the candidate's language)."""
        logger.info(
            f"GenerateSessionSummary called: session_id={request.session_id}, "
            f"num_questions={len(request.questions_and_answers)}"
        )
        language_preference = _extract_bilingual_metadata(context)["language_preference"]
        logger.info(f"GenerateSessionSummary flow: language={language_preference}")

        llm_service = self._registry.llm_service
        if llm_service is not None:
            with llm_failures_as_grpc_status(context, "GenerateSessionSummary"):
                with _rpc_llm_budget(context, lane=LANE_EVAL, tag="GenerateSessionSummary", req=request):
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
