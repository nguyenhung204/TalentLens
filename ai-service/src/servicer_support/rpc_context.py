"""gRPC context helpers: metadata extraction, liveness, deadline-bound LLM budgets."""

from __future__ import annotations

import contextlib
import json
import logging
from urllib.parse import unquote

import grpc

from cv_analysis.llm_client import llm_call_budget, llm_usage_scope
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
# P1 uplink contract: declared mic container so STT/assembly never guess.
METADATA_AUDIO_FORMAT = "x-audio-format"
# "uri" → each comma-separated hotword is percent-encoded (gRPC metadata is
# ASCII-only and a comma inside a hotword must not split it).
METADATA_STT_HOTWORDS_ENCODING = "x-stt-hotwords-encoding"

# Wire values (gateway enum) → internal engine format names.
AUDIO_FORMAT_PCM = "pcm"
AUDIO_FORMAT_WEBM = "webm"
_AUDIO_FORMAT_WIRE: dict[str, str] = {
    "pcm_s16le_16k": AUDIO_FORMAT_PCM,
    "webm_opus": AUDIO_FORMAT_WEBM,
}

# Default values when metadata is not provided
DEFAULT_LANGUAGE_PREFERENCE = "en"
DEFAULT_INTERVIEW_PHASE = "structured"
DEFAULT_HAS_CV = False

# Leave the caller a little slack to receive our (fallback) answer before its
# own deadline fires.
RPC_DEADLINE_SAFETY_SECONDS = 0.25
# grpcio reports "no deadline" as a huge time_remaining().
_NO_DEADLINE_THRESHOLD_SECONDS = 1e7


@contextlib.contextmanager
def rpc_llm_budget(
    context: grpc.ServicerContext,
    *,
    lane: str,
    cap_seconds: float | None = None,
    tag: str | None = None,
    req: object | None = None,
):
    """LLM budget bound to the caller's gRPC deadline and liveness.

    Every model attempt inside the block is capped by ``context.time_remaining()``
    (minus a small safety margin) and skipped once ``context.is_active()`` turns
    False, so a cancelled / timed-out RPC stops burning provider quota and
    worker threads. The calls are grouped in an ``llm_usage_scope`` named
    ``tag`` (default: the lane), keyed by ``req.session_id`` when the request
    has one, so the RPC's token cost is logged once per call.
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
    session_id = str(getattr(req, "session_id", "") or "") or None
    with llm_usage_scope(tag or lane, session_id=session_id), llm_call_budget(
        seconds,
        lane=lane,
        is_active=is_active if callable(is_active) else None,
    ) as budget:
        yield budget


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


def parse_audio_format(raw: str | None) -> str | None:
    """Map an ``x-audio-format`` value to ``pcm`` / ``webm`` (None = legacy sniffing).

    Unknown values are treated as absent: the legacy auto-detect path is the
    safe fallback for an old or misconfigured client.
    """
    if not raw:
        return None
    return _AUDIO_FORMAT_WIRE.get(str(raw).strip().lower())


def extract_audio_format(context: grpc.ServicerContext) -> str | None:
    """Declared uplink format of a StreamAudio call (None when not declared)."""
    try:
        return parse_audio_format(extract_metadata_value(context, METADATA_AUDIO_FORMAT))
    except Exception:  # noqa: BLE001 — metadata access must never break a stream
        return None


def decode_stt_hotwords(raw: str | None, encoding: str | None = None) -> list[str]:
    """Split ``x-stt-hotwords``; percent-decode each item when encoding is ``uri``."""
    if not raw:
        return []
    uri = (encoding or "").strip().lower() == "uri"
    out: list[str] = []
    for part in str(raw).split(","):
        item = unquote(part) if uri else part
        item = item.strip()
        if item:
            out.append(item)
    return out


def extract_stt_hotwords(context: grpc.ServicerContext) -> list[str] | None:
    """Hotwords re-read with their declared encoding; None when not URI-encoded.

    None tells the caller to keep the legacy (plain comma split) list it
    already has.
    """
    try:
        encoding = extract_metadata_value(context, METADATA_STT_HOTWORDS_ENCODING)
        if (encoding or "").strip().lower() != "uri":
            return None
        return decode_stt_hotwords(
            extract_metadata_value(context, METADATA_STT_HOTWORDS), encoding
        )
    except Exception:  # noqa: BLE001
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
