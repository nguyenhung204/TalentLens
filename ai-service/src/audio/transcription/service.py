"""gRPC TranscriptionService — orchestrates engine over bidirectional streams."""

from __future__ import annotations

import logging
import time
from typing import Any, Generator, Iterator

import grpc

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from .config import normalize_hotwords
from .engines import StubTranscriptionEngine, WhisperTranscriptionEngine
from .idle_source import IDLE, IdleAwareChunks
from .types import TranscriptionEngine, TranscriptionSegment

logger = logging.getLogger(__name__)


class TranscriptionService:
    """Accepts audio chunks via gRPC and yields partial/final transcripts."""

    def __init__(self, engine: TranscriptionEngine | None = None) -> None:
        self._engine = engine or StubTranscriptionEngine()
        logger.info(
            "TranscriptionService initialized with engine: %s",
            type(self._engine).__name__,
        )

    @property
    def engine(self) -> TranscriptionEngine:
        return self._engine

    def process_stream(
        self,
        request_iterator: Iterator[pb2.AudioChunk],
        context: grpc.ServicerContext,
        language_hint: str | None = None,
        hotwords: list[str] | None = None,
        cadence_out: dict[str, Any] | None = None,
        input_format: str | None = None,
        stt_out: dict[str, Any] | None = None,
    ) -> Generator[pb2.AudioResult, None, None]:
        cleaned_hotwords = normalize_hotwords(hotwords)
        logger.info(
            "TranscriptionService: stream processing started "
            "(language_hint=%s hotwords=%s)",
            language_hint,
            cleaned_hotwords,
        )
        stream_engine = (
            self._engine.create_stream_engine()
            if isinstance(self._engine, WhisperTranscriptionEngine)
            else self._engine
        )
        stream_engine.reset()
        if language_hint and hasattr(stream_engine, "set_language_hint"):
            stream_engine.set_language_hint(language_hint)
        if hasattr(stream_engine, "set_hotwords"):
            stream_engine.set_hotwords(cleaned_hotwords)
        if input_format and hasattr(stream_engine, "set_input_format"):
            # Declared uplink container (x-audio-format): no auto-detection.
            stream_engine.set_input_format(input_format)
        chunk_count = 0
        start_time = time.monotonic()
        stream_finalized = False

        def _capture_cadence(segment: TranscriptionSegment) -> None:
            if (
                cadence_out is not None
                and segment.is_final
                and isinstance(segment.cadence, dict)
            ):
                cadence_out.clear()
                cadence_out.update(segment.cadence)

        chunks = self._with_idle_finalize(request_iterator, stream_engine)
        try:
            for chunk in chunks:
                if not context.is_active():
                    logger.info("TranscriptionService: context cancelled, stopping")
                    break

                if chunk is IDLE:
                    # Uplink stalled with an utterance pending: commit it as if
                    # trailing silence had arrived (no-op when nothing pending).
                    for segment in stream_engine.finalize_idle_utterance():
                        _capture_cadence(segment)
                        yield self._make_result(segment)
                    continue

                chunk_count += 1

                if chunk.is_final:
                    if chunk.data:
                        partial_segments = stream_engine.feed_chunk(chunk.data)
                        for segment in partial_segments:
                            if not segment.is_final:
                                yield self._make_result(segment)

                    final_segments = stream_engine.finalize()
                    stream_finalized = True
                    for segment in final_segments:
                        _capture_cadence(segment)
                        yield self._make_result(segment)

                    if not final_segments or not any(s.is_final for s in final_segments):
                        yield pb2.AudioResult(
                            transcription=pb2.TranscriptionResult(
                                text="",
                                is_final=True,
                                detected_language="unknown",
                            )
                        )
                else:
                    segments = stream_engine.feed_chunk(chunk.data)
                    for segment in segments:
                        if segment.is_final:
                            _capture_cadence(segment)
                        yield self._make_result(segment)

            if not stream_finalized and chunk_count > 0 and context.is_active():
                final_segments = stream_engine.finalize()
                stream_finalized = True
                for segment in final_segments:
                    _capture_cadence(segment)
                    yield self._make_result(segment)
                if not final_segments or not any(
                    segment.is_final for segment in final_segments
                ):
                    yield pb2.AudioResult(
                        transcription=pb2.TranscriptionResult(
                            text="",
                            is_final=True,
                            detected_language="unknown",
                        )
                    )
        except Exception as e:
            logger.error("TranscriptionService: error processing stream: %s", e)
            yield pb2.AudioResult(
                transcription=pb2.TranscriptionResult(
                    text="",
                    is_final=True,
                    detected_language="unknown",
                )
            )
        finally:
            self._capture_stt_confidence(stream_engine, stt_out)
            if stream_engine is not self._engine:
                stream_engine.reset()

        elapsed_ms = int((time.monotonic() - start_time) * 1000)
        logger.info(
            "TranscriptionService: stream complete. Processed %d chunks in %dms",
            chunk_count,
            elapsed_ms,
        )

    @staticmethod
    def _with_idle_finalize(
        request_iterator: Iterator[Any], stream_engine: Any
    ) -> Iterator[Any]:
        """Interleave IDLE markers on uplink gaps when the engine supports it."""
        idle_seconds = float(getattr(stream_engine, "idle_finalize_seconds", 0.0) or 0.0)
        if idle_seconds <= 0 or not callable(
            getattr(stream_engine, "finalize_idle_utterance", None)
        ):
            return request_iterator
        return iter(IdleAwareChunks(request_iterator, idle_seconds))

    @staticmethod
    def _capture_stt_confidence(
        stream_engine: Any, stt_out: dict[str, Any] | None
    ) -> None:
        """Copy the stream's STT confidence summary (P5) before the engine resets."""
        if stt_out is None:
            return
        summary_fn = getattr(stream_engine, "stt_confidence_summary", None)
        if not callable(summary_fn):
            return
        try:
            summary = summary_fn()
        except Exception as exc:  # noqa: BLE001 — never break a stream for metrics
            logger.debug("STT confidence summary unavailable: %s", exc)
            return
        if isinstance(summary, dict) and summary:
            stt_out.clear()
            stt_out.update(summary)

    def _make_result(self, segment: TranscriptionSegment) -> pb2.AudioResult:
        # Intentionally omit cadence — keep realtime gRPC payload small.
        return pb2.AudioResult(
            transcription=pb2.TranscriptionResult(
                text=segment.text,
                is_final=segment.is_final,
                detected_language=segment.detected_language,
            )
        )

    def shutdown(self) -> None:
        logger.info("TranscriptionService shut down")
