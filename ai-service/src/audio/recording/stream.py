"""Realtime recording-stream orchestration for the gRPC transport."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Iterator
from typing import Any

import grpc

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

logger = logging.getLogger(__name__)

ASSEMBLY_LOCK_TTL_SECONDS = 900.0
ASSEMBLY_MIN_CONTAINER_BYTES = 10 * 1024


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

        turn_id = getattr(assembly_state, "turn_id", "")
        lock_key = f"{assembly_state.session_id}:{turn_id}:{assembly_state.question_id}"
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


def _disarm_nudge_on_publish_failure(
    publish_future: Any,
    *,
    session_id: str,
    question_id: str,
    set_last_turn_scripted: Callable[[str, bool], None],
) -> None:
    def _on_done(future: Any) -> None:
        try:
            published = bool(future.result())
        except Exception:  # noqa: BLE001
            published = False
        if not published:
            logger.error(
                "[Assembly Publish] Kafka publish failed for %s. "
                "Clearing verbal nudge to keep UX sync with DB.",
                question_id,
            )
            set_last_turn_scripted(session_id, False)

    publish_future.add_done_callback(_on_done)


def iter_stream_audio(
    *,
    request_iterator: Iterator[pb2.AudioChunk],
    context: grpc.ServicerContext,
    transcription_service: Any,
    flow_controller: Any,
    audio_assembler: Any,
    assembly_guard: StreamAudioAssemblerGuard,
    language_hint: str | None,
    hotwords: list[str],
    metadata_question_id: str | None,
    metadata_turn_id: str | None,
    next_turn_id: Callable[[str], str],
    set_last_turn_scripted: Callable[[str, bool], None],
    stub_stream: Callable[
        [Iterator[pb2.AudioChunk], grpc.ServicerContext],
        Iterator[pb2.AudioResult],
    ],
) -> Iterator[pb2.AudioResult]:
    """Bidirectional streaming for real-time audio processing."""
    logger.info(
        "StreamAudio stream opened (language=%s hotwords=%s)",
        language_hint,
        hotwords,
    )

    if transcription_service is None:
        yield from stub_stream(request_iterator, context)
        return

    # Low-latency: tell client it is safe to stream immediately
    yield pb2.AudioResult(
        flow_control=pb2.FlowControlSignal(signal=pb2.READY),
    )

    assembly_state = None
    cadence_out: dict = {}

    def _wrapped_chunks():
        nonlocal assembly_state
        for chunk in request_iterator:
            if not context.is_active():
                break

            if audio_assembler is not None and chunk.session_id:
                try:
                    if assembly_state is None:
                        # Prefer real workflow question id from gateway metadata
                        # (x-question-id) over auto greeting/1 turn counters.
                        assembly_question_id = (
                            (metadata_question_id or "").strip()
                            or next_turn_id(chunk.session_id)
                        )
                        begin_kwargs = {
                            "session_id": chunk.session_id,
                            "question_id": assembly_question_id,
                            "user_id": "stream",
                            "language": language_hint,
                        }
                        turn_id = (metadata_turn_id or "").strip()
                        if turn_id:
                            begin_kwargs["turn_id"] = turn_id
                        try:
                            assembly_state = audio_assembler.begin_assembly(**begin_kwargs)
                        except TypeError as exc:
                            if "turn_id" not in begin_kwargs or "turn_id" not in str(exc):
                                raise
                            begin_kwargs.pop("turn_id")
                            assembly_state = audio_assembler.begin_assembly(**begin_kwargs)
                    if chunk.data:
                        assembly_state = audio_assembler.append_chunk(
                            assembly_state, chunk.data
                        )
                    # Defense: utterance-final with no metadata still stays on
                    # one assembly for the stream lifetime; gateway rotates by
                    # ending the gRPC stream and reopening with a new
                    # x-question-id between listening windows.
                except Exception as exc:  # noqa: BLE001
                    logger.warning(f"Audio assembly error: {exc}")

            # No server-side throttling here on purpose: the registry's
            # FlowController is one process-wide buffer (not per stream) and has
            # no should_wait(); gRPC HTTP/2 flow control already back-pressures
            # the sender, and dropping/delaying answer audio would lose data.
            yield chunk

    yield from transcription_service.process_stream(
        _wrapped_chunks(),
        context,
        language_hint=language_hint,
        hotwords=hotwords,
        cadence_out=cadence_out,
    )

    if cadence_out and assembly_state is not None:
        assembly_state.cadence = dict(cadence_out)

    if audio_assembler is not None and assembly_state is not None:
        try:
            result = assembly_guard.safe_finalize_assembly(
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
                publish_future = getattr(result, "publish_future", None)
                if publish_future is not None:
                    # audio.assembled is published by the background offline-STT
                    # job; arm the nudge now (RouteNextTurn will not wait for
                    # offline STT) and disarm it if that publish fails.
                    is_scripted = bool(cadence_out.get("is_scripted_flag"))
                    set_last_turn_scripted(result.session_id, is_scripted)
                    logger.info(
                        "[Cadence Gate] Set last_turn_scripted=%s session=%s wpm=%s "
                        "(audio.assembled publish pending)",
                        is_scripted,
                        result.session_id,
                        cadence_out.get("wpm"),
                    )
                    if is_scripted:
                        _disarm_nudge_on_publish_failure(
                            publish_future,
                            session_id=result.session_id,
                            question_id=assembly_state.question_id,
                            set_last_turn_scripted=set_last_turn_scripted,
                        )
                elif getattr(result, "kafka_published", False):
                    is_scripted = bool(cadence_out.get("is_scripted_flag"))
                    set_last_turn_scripted(result.session_id, is_scripted)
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
