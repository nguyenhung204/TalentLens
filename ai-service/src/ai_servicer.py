"""AI Service gRPC servicer implementation.

Implements all RPC methods defined in ai_service.proto with stub responses.
Each method delegates to the appropriate internal service from the ServiceRegistry
when available, falling back to placeholder responses for initial development.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import uuid
from collections import OrderedDict
from typing import TYPE_CHECKING, Any, Iterator

import grpc

# Import generated protobuf stubs (path configured via generated_imports)
import generated_imports  # noqa: F401
import ai_service_pb2 as pb2
import ai_service_pb2_grpc as pb2_grpc

from interview.flow_manager import ConversationEntry, InterviewFlowManager
from audio.recording import (
    StreamAudioAssemblerGuard,
    iter_stream_audio,
)
from mail_ai import MailAICapabilities
from cv_analysis.groq_client import LANE_BATCH, LANE_LIVE, llm_call_budget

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
METADATA_TURN_ID = "x-turn-id"

# Default values when metadata is not provided
DEFAULT_LANGUAGE_PREFERENCE = "en"
DEFAULT_INTERVIEW_PHASE = "structured"
DEFAULT_HAS_CV = False


# Leave the caller a little slack to receive our (fallback) answer before its
# own deadline fires.
_RPC_DEADLINE_SAFETY_SECONDS = 0.25

# In-memory per-session maps (turn counter, scripted-reading nudge) are cleared
# by GenerateSessionSummary, but abandoned sessions never reach it. Bound them.
_SESSION_STATE_MAX_ENTRIES = int(os.environ.get("AI_SESSION_STATE_MAX_ENTRIES", "5000"))
_SESSION_STATE_TTL_SECONDS = float(
    os.environ.get("AI_SESSION_STATE_TTL_SECONDS", str(12 * 3600))
)


class _ExpiringSessionMap:
    """LRU + TTL bounded ``session_id -> value`` map (caller provides locking).

    Entries expire ``ttl_seconds`` after their last write and the least
    recently written entries are evicted beyond ``max_entries``. The TTL is far
    longer than any interview so live sessions never lose their turn counter.
    """

    def __init__(self, *, max_entries: int, ttl_seconds: float) -> None:
        self._max_entries = max(1, int(max_entries))
        self._ttl_seconds = float(ttl_seconds)
        self._items: OrderedDict[str, tuple[float, Any]] = OrderedDict()

    def _expire(self, now: float) -> None:
        while self._items:
            key, (written_at, _value) = next(iter(self._items.items()))
            if now - written_at <= self._ttl_seconds:
                break
            self._items.pop(key, None)

    def get(self, key: str, default: Any = None) -> Any:
        now = time.monotonic()
        self._expire(now)
        item = self._items.get(key)
        return default if item is None else item[1]

    def __setitem__(self, key: str, value: Any) -> None:
        now = time.monotonic()
        self._items.pop(key, None)
        self._items[key] = (now, value)
        self._expire(now)
        while len(self._items) > self._max_entries:
            self._items.popitem(last=False)

    def pop(self, key: str, default: Any = None) -> Any:
        item = self._items.pop(key, None)
        return default if item is None else item[1]

    def __contains__(self, key: object) -> bool:
        return self.get(key) is not None  # type: ignore[arg-type]

    def __len__(self) -> int:
        self._expire(time.monotonic())
        return len(self._items)


def _rpc_llm_budget(
    context: grpc.ServicerContext,
    *,
    lane: str,
    cap_seconds: float | None = None,
):
    """LLM budget bound to the caller's gRPC deadline and liveness.

    Every model attempt inside the block is capped by ``context.time_remaining()``
    (minus a small safety margin) and skipped once ``context.is_active()`` turns
    False, so a cancelled / timed-out RPC stops burning provider quota and
    worker threads.
    """
    seconds = cap_seconds
    try:
        remaining = context.time_remaining()
    except Exception:  # noqa: BLE001
        remaining = None
    if isinstance(remaining, (int, float)) and remaining < 1e7:
        bounded = max(0.0, float(remaining) - _RPC_DEADLINE_SAFETY_SECONDS)
        seconds = bounded if seconds is None else min(seconds, bounded)
    is_active = getattr(context, "is_active", None)
    return llm_call_budget(
        seconds,
        lane=lane,
        is_active=is_active if callable(is_active) else None,
    )


def _rpc_cancelled(context: grpc.ServicerContext) -> bool:
    try:
        return context.is_active() is False
    except Exception:  # noqa: BLE001
        return False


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
        llm_service = registry.llm_service
        # The existing interview LLM client is adapted at the boundary; no Mail
        # capability reaches into a provider SDK or persistence layer.
        self._mail_ai = MailAICapabilities(
            getattr(llm_service, "_llm_client", None) if llm_service is not None else None
        )
        self._flow_manager = InterviewFlowManager()
        self._assembly_guard = StreamAudioAssemblerGuard()
        self._turn_counter_lock = threading.Lock()
        self._turn_counter_by_session = _ExpiringSessionMap(
            max_entries=_SESSION_STATE_MAX_ENTRIES,
            ttl_seconds=_SESSION_STATE_TTL_SECONDS,
        )
        # Soft integrity: last turn flagged as scripted reading (verbal nudge once).
        self._scripted_lock = threading.Lock()
        self._last_turn_scripted = _ExpiringSessionMap(
            max_entries=_SESSION_STATE_MAX_ENTRIES,
            ttl_seconds=_SESSION_STATE_TTL_SECONDS,
        )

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

    def GenerateInvitationEmailDrafts(
        self,
        request: pb2.InvitationEmailDraftRequest,
        context: grpc.ServicerContext,
    ) -> pb2.InvitationEmailDraftResponse:
        """Return three editable invitation-email drafts and never send mail."""
        language = request.language if request.language in ("en", "vi") else "en"
        if request.invite_id == "mail-content-assist":
            with _rpc_llm_budget(context, lane=LANE_BATCH):
                return self._generate_mail_content_assistance(request, language)
        fallback = self._invitation_email_fallbacks(request, language)
        llm_service = self._registry.llm_service
        if llm_service is None or _rpc_cancelled(context):
            return pb2.InvitationEmailDraftResponse(drafts=fallback)

        system_prompt = (
            "Write recruiting invitation email drafts only. Return JSON with a "
            "drafts array of exactly three objects, each containing subject and body. "
            "Never claim the interview is scheduled, do not invent company facts, "
            "and preserve the supplied interview URL and expiry exactly."
        )
        user_prompt = json.dumps(
            {
                "candidate_name": request.candidate_name,
                "job_title": request.job_title,
                "organization_name": request.organization_name,
                "interview_url": request.interview_url,
                "expires_at": request.expires_at,
                "recruiter_name": request.recruiter_name,
                "language": language,
            }
        )
        try:
            with _rpc_llm_budget(context, lane=LANE_BATCH):
                payload = llm_service._llm_client.generate_json(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=0.55,
                    max_tokens=1200,
                )
            raw_drafts = payload.get("drafts", []) if isinstance(payload, dict) else []
            drafts = [
                pb2.InvitationEmailDraft(subject=item["subject"].strip(), body=item["body"].strip())
                for item in raw_drafts[:3]
                if isinstance(item, dict)
                and isinstance(item.get("subject"), str)
                and isinstance(item.get("body"), str)
                and item["subject"].strip()
                and item["body"].strip()
            ]
            if len(drafts) == 3:
                return pb2.InvitationEmailDraftResponse(drafts=drafts)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Invitation email draft generation failed: %s", exc)
        return pb2.InvitationEmailDraftResponse(drafts=fallback)

    def _generate_mail_content_assistance(
        self,
        request: pb2.InvitationEmailDraftRequest,
        language: str,
    ) -> pb2.InvitationEmailDraftResponse:
        """AI assistance for HR's reusable content presets, never for HTML design."""
        fallback_subject = request.organization_name or (
            "Thư mời phỏng vấn {{campaign_title}}" if language == "vi"
            else "Interview invitation for {{campaign_title}}"
        )
        fallback_body = request.candidate_name or (
            "Chào {{candidate_name}},\n\nChúng tôi mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\nTrân trọng,\n{{recruiter_name}}"
            if language == "vi" else
            "Hi {{candidate_name}},\n\nWe invite you to interview for {{campaign_title}}.\n\nBest regards,\n{{recruiter_name}}"
        )
        fallback = [pb2.InvitationEmailDraft(subject=fallback_subject, body=fallback_body)]
        llm_service = self._registry.llm_service
        if llm_service is None:
            return pb2.InvitationEmailDraftResponse(drafts=fallback)
        try:
            payload = llm_service._llm_client.generate_json(
                system_prompt=(
                    "You are an HR email-writing assistant. Return JSON with a drafts array of up to three "
                    "editable objects, each with subject and body. Apply the recruiter instruction to the current "
                    "email. Do not produce HTML or CSS, do not invent company facts, and preserve any {{...}} "
                    "variables that appear in the current content. Write in the requested language."
                ),
                user_prompt=json.dumps({
                    "instruction": request.job_title,
                    "current_subject": request.organization_name,
                    "current_body": request.candidate_name,
                    "language": language,
                }),
                temperature=0.45,
                max_tokens=1200,
            )
            raw_drafts = payload.get("drafts", []) if isinstance(payload, dict) else []
            drafts = [
                pb2.InvitationEmailDraft(subject=item["subject"].strip(), body=item["body"].strip())
                for item in raw_drafts[:3]
                if isinstance(item, dict)
                and isinstance(item.get("subject"), str)
                and isinstance(item.get("body"), str)
                and item["subject"].strip() and item["body"].strip()
            ]
            if drafts:
                return pb2.InvitationEmailDraftResponse(drafts=drafts)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Mail content assistance failed: %s", exc)
        return pb2.InvitationEmailDraftResponse(drafts=fallback)

    def GenerateMailContent(
        self,
        request: pb2.MailContentRequest,
        context: grpc.ServicerContext,
    ) -> pb2.MailContentResponse:
        """Generate a proposal only. Failed calls never return blank content."""
        try:
            with _rpc_llm_budget(context, lane=LANE_BATCH):
                result = self._mail_ai.generate_content(
                    action=request.action,
                    instruction=request.instruction,
                    subject=request.subject,
                    body=request.body,
                    language=request.language,
                    campaign_context=request.campaign_context,
                )
            logger.info(
                "GenerateMailContent action=%s | subject_changed=%s | in=%r | out=%r",
                request.action,
                result.subject != request.subject,
                request.subject[:80],
                result.subject[:80],
            )
            return pb2.MailContentResponse(subject=result.subject, body=result.body)
        except ValueError as exc:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(exc))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Mail content generation failed: %s", exc)
            context.abort(grpc.StatusCode.UNAVAILABLE, "Mail content generation is unavailable")

    def GenerateMailDesign(
        self,
        request: pb2.MailDesignRequest,
        context: grpc.ServicerContext,
    ) -> pb2.MailDesignResponse:
        """Generate validated layout markup; organization scoping happens upstream."""
        try:
            with _rpc_llm_budget(context, lane=LANE_BATCH):
                result = self._mail_ai.generate_design(
                    prompt=request.prompt, language=request.language
                )
            return pb2.MailDesignResponse(html=result.html, style=result.style)
        except ValueError as exc:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(exc))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Mail design generation failed: %s", exc)
            context.abort(grpc.StatusCode.UNAVAILABLE, "Mail design generation is unavailable")

    @staticmethod
    def _invitation_email_fallbacks(
        request: pb2.InvitationEmailDraftRequest,
        language: str,
    ) -> list[pb2.InvitationEmailDraft]:
        if language == "vi":
            return [
                pb2.InvitationEmailDraft(
                    subject=f"Lời mời phỏng vấn vị trí {request.job_title}",
                    body=f"Chào {request.candidate_name},\n\n{request.organization_name} mời bạn hoàn thành phỏng vấn cho vị trí {request.job_title}.\n\nTruy cập phỏng vấn: {request.interview_url}\nLink có hiệu lực đến: {request.expires_at}\n\nTrân trọng,\n{request.recruiter_name}",
                ),
                pb2.InvitationEmailDraft(
                    subject=f"Mời bạn tham gia phỏng vấn {request.job_title}",
                    body=f"Chào {request.candidate_name},\n\nCảm ơn bạn đã quan tâm đến {request.organization_name}. Vui lòng dùng link dưới đây để bắt đầu phỏng vấn {request.job_title}:\n{request.interview_url}\n\nHạn sử dụng: {request.expires_at}\n\n{request.recruiter_name}",
                ),
                pb2.InvitationEmailDraft(
                    subject=f"Interview invitation: {request.job_title}",
                    body=f"Chào {request.candidate_name},\n\nBạn đã được mời tham gia phỏng vấn cho vị trí {request.job_title}.\n\nLink phỏng vấn: {request.interview_url}\nHết hạn: {request.expires_at}\n\nTrân trọng,\n{request.recruiter_name}",
                ),
            ]
        return [
            pb2.InvitationEmailDraft(subject=f"Interview invitation for {request.job_title}", body=f"Hello {request.candidate_name},\n\n{request.organization_name} invites you to complete an interview for {request.job_title}.\n\nStart your interview: {request.interview_url}\nThis link expires: {request.expires_at}\n\nBest regards,\n{request.recruiter_name}"),
            pb2.InvitationEmailDraft(subject=f"Your {request.job_title} interview", body=f"Hello {request.candidate_name},\n\nThank you for your interest in {request.organization_name}. Please use the link below to begin your interview for {request.job_title}:\n{request.interview_url}\n\nExpiry: {request.expires_at}\n\n{request.recruiter_name}"),
            pb2.InvitationEmailDraft(subject=f"Action required: {request.job_title} interview invitation", body=f"Hello {request.candidate_name},\n\nYou have been invited to interview for {request.job_title}.\n\nInterview link: {request.interview_url}\nAvailable until: {request.expires_at}\n\nBest regards,\n{request.recruiter_name}"),
        ]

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
            if llm_service is not None and not _rpc_cancelled(context):
                with _rpc_llm_budget(context, lane=LANE_LIVE):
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

        # HR-prescribed bank question: skip LLM, extract expected_concepts only.
        prescribed = (getattr(request, "prescribed_question_text", None) or "").strip()
        if prescribed:
            from interview.context_budget import enforce_single_question

            prescribed = enforce_single_question(prescribed)
            from interview.context_budget import extract_expected_concepts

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
            with _rpc_llm_budget(context, lane=LANE_LIVE):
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
            with _rpc_llm_budget(context, lane=LANE_BATCH):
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
            with _rpc_llm_budget(context, lane=LANE_LIVE):
                return llm_service.route_next_turn(
                    request,
                    scripted_reading_nudge=scripted_nudge,
                )

        lang = (
            request.language_preference
            if request.language_preference in ("en", "vi")
            else "en"
        )
        from interview.turn_routing import ROUTE_FALLBACK_SPOKEN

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
                # Persist off the gRPC stream thread so MinIO/DB latency
                # does not delay client onEnd / next turn.
                import threading

                threading.Thread(
                    target=self._persist_tts_best_effort,
                    args=(request, list(buffered)),
                    daemon=True,
                    name=f"tts-persist-{request.session_id[:8]}",
                ).start()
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
        try:
            import os

            from audit.rich_media.tts_clips import (
                default_db_connect,
                merge_wav_chunks,
                persist_tts_clip,
            )

            wav = merge_wav_chunks(chunks)
            if not wav:
                return
            minio_client = self._registry.minio_client
            if minio_client is None:
                logger.warning("TTS persist skipped: no minio_client")
                return
            bucket = self._registry.get_config(
                "minio_bucket",
                os.environ.get("MINIO_BUCKET", "interview-platform"),
            )
            persist_tts_clip(
                minio_client=minio_client,
                bucket=bucket,
                session_id=request.session_id,
                question_id=getattr(request, "question_id", "") or "",
                tts_start_ms=int(getattr(request, "tts_start_ms", 0) or 0),
                wav_bytes=wav,
                db_connect=default_db_connect,
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "TTS persist failed session=%s: %s",
                getattr(request, "session_id", ""),
                exc,
            )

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
        metadata = _extract_bilingual_metadata(context)
        language_preference = metadata["language_preference"]
        llm_service = self._registry.llm_service
        if llm_service is not None:
            with _rpc_llm_budget(context, lane=LANE_BATCH):
                return llm_service.evaluate_session(
                    request,
                    language_preference=language_preference,
                )
        return pb2.SessionEvaluationResponse(
            overall_score=5.0,
            performance_rating="average",
            summary_text="Evaluation pending.",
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
            with _rpc_llm_budget(context, lane=LANE_BATCH):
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
