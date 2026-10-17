"""gRPC context helpers: metadata extraction, liveness, deadline-bound LLM budgets."""

from __future__ import annotations

import json
import logging

import grpc

from cv_analysis.groq_client import llm_call_budget
from interview.flow_manager import ConversationEntry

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
RPC_DEADLINE_SAFETY_SECONDS = 0.25
# grpcio reports "no deadline" as a huge time_remaining().
_NO_DEADLINE_THRESHOLD_SECONDS = 1e7


def rpc_llm_budget(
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
    if isinstance(remaining, (int, float)) and remaining < _NO_DEADLINE_THRESHOLD_SECONDS:
        bounded = max(0.0, float(remaining) - RPC_DEADLINE_SAFETY_SECONDS)
        seconds = bounded if seconds is None else min(seconds, bounded)
    is_active = getattr(context, "is_active", None)
    return llm_call_budget(
        seconds,
        lane=lane,
        is_active=is_active if callable(is_active) else None,
    )


def rpc_cancelled(context: grpc.ServicerContext) -> bool:
    try:
        return context.is_active() is False
    except Exception:  # noqa: BLE001
        return False


def extract_metadata_value(context: grpc.ServicerContext, key: str) -> str | None:
    """Return the first invocation-metadata value for ``key`` (or None)."""
    metadata = context.invocation_metadata()
    if metadata is None:
        return None
    for k, v in metadata:
        if k == key:
            return v
    return None


def extract_bilingual_metadata(context: grpc.ServicerContext) -> dict:
    """Language preference, phase, has_cv and conversation history from headers."""
    language_preference = (
        extract_metadata_value(context, METADATA_LANGUAGE_PREFERENCE)
        or DEFAULT_LANGUAGE_PREFERENCE
    )
    interview_phase = (
        extract_metadata_value(context, METADATA_INTERVIEW_PHASE)
        or DEFAULT_INTERVIEW_PHASE
    )
    has_cv_raw = extract_metadata_value(context, METADATA_HAS_CV)
    has_cv = has_cv_raw.lower() in ("true", "1", "yes") if has_cv_raw else DEFAULT_HAS_CV

    # Conversation history is passed as JSON-encoded array
    conversation_history: list[ConversationEntry] = []
    history_raw = extract_metadata_value(context, METADATA_CONVERSATION_HISTORY)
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
