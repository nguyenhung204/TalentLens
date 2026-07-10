"""TranscriptionService - Real-time audio transcription using Whisper streaming.

Provides speech-to-text transcription by accepting audio chunks via gRPC
bidirectional streaming and emitting partial/final TranscriptionResult messages.

Architecture:
    TranscriptionService uses a TranscriptionEngine abstraction that allows
    plugging in a real Whisper model or a stub for development/testing.

Requirements validated: 5.3, 5.4
- Performs real-time transcription using Whisper in streaming chunk mode
- Emits partial transcription results back via the gRPC stream
- Publishes the final transcript text back through the gRPC stream
"""

from __future__ import annotations

import logging
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Generator, Iterator

import grpc

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

logger = logging.getLogger(__name__)


@dataclass
class TranscriptionSegment:
    """A partial or final transcription result from the engine."""

    text: str
    is_final: bool
    detected_language: str = "unknown"  # "vi", "en", or "unknown"


class TranscriptionEngine(ABC):
    """Abstract interface for a transcription engine.

    Implementations should process audio data and yield transcription segments.
    The real implementation would load the Whisper model; the stub returns
    placeholder text for development.
    """

    @abstractmethod
    def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
        """Feed an audio chunk to the engine and get any available segments.

        Args:
            audio_data: Raw audio bytes (PCM 16kHz mono expected for Whisper).

        Returns:
            A list of TranscriptionSegment results (may be empty if the engine
            needs more data before producing output).
        """
        ...

    @abstractmethod
    def finalize(self) -> list[TranscriptionSegment]:
        """Signal end of audio stream and flush any remaining transcription.

        Returns:
            Final transcription segments from any buffered audio.
        """
        ...

    @abstractmethod
    def reset(self) -> None:
        """Reset the engine state for a new transcription session."""
        ...


class StubTranscriptionEngine(TranscriptionEngine):
    """Stub transcription engine for development and testing.

    Accumulates audio chunks and returns placeholder transcription text.
    Emits a partial result every N chunks and a final result on finalize().
    """

    def __init__(self, partial_interval: int = 5) -> None:
        """Initialize the stub engine.

        Args:
            partial_interval: Number of chunks between partial result emissions.
        """
        self._partial_interval = partial_interval
        self._chunk_count = 0
        self._total_bytes = 0
        self._accumulated_bytes = 0

    def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
        """Accumulate chunk and emit partial transcription at intervals."""
        self._chunk_count += 1
        self._total_bytes += len(audio_data)
        self._accumulated_bytes += len(audio_data)

        segments: list[TranscriptionSegment] = []

        if self._chunk_count % self._partial_interval == 0:
            segments.append(
                TranscriptionSegment(
                    text=f"[partial transcription: {self._chunk_count} chunks, "
                    f"{self._total_bytes} bytes received]",
                    is_final=False,
                )
            )

        return segments

    def finalize(self) -> list[TranscriptionSegment]:
        """Emit final transcription with summary of processed audio."""
        if self._total_bytes == 0:
            return []

        final_text = (
            f"[Transcription complete: processed {self._chunk_count} chunks, "
            f"{self._total_bytes} bytes total]"
        )
        segments = [TranscriptionSegment(text=final_text, is_final=True)]

        return segments

    def reset(self) -> None:
        """Reset accumulation state."""
        self._chunk_count = 0
        self._total_bytes = 0
        self._accumulated_bytes = 0


class WhisperTranscriptionEngine(TranscriptionEngine):
    """Real Whisper-based transcription engine.

    When available, this loads the Whisper model and processes audio in
    streaming chunk mode. For now, this serves as the integration point
    for the real model.

    Usage:
        engine = WhisperTranscriptionEngine(model_name="base")
        # Feed audio chunks and collect segments
    """

    def __init__(self, model_name: str = "base") -> None:
        """Initialize the Whisper engine.

        Args:
            model_name: Whisper model size (tiny, base, small, medium, large).
                        Uses the multilingual variant (not .en) to support
                        Vietnamese and English auto-detection.
        """
        # Ensure we use multilingual model (strip .en suffix if present)
        if model_name.endswith(".en"):
            model_name = model_name[: -len(".en")]
        self._model_name = model_name
        self._model = None
        self._audio_buffer = bytearray()
        self._sample_rate = 16000  # Whisper expects 16kHz
        # Minimum bytes before attempting transcription (roughly 1 second of audio at 16kHz mono 16-bit)
        self._min_buffer_size = self._sample_rate * 2  # 32KB ~= 1 second
        self._loaded = False

        self._try_load_model()

    def _try_load_model(self) -> None:
        """Attempt to load the Whisper model. Gracefully handle if not installed."""
        try:
            import whisper  # type: ignore[import-untyped]

            self._model = whisper.load_model(self._model_name)
            self._loaded = True
            logger.info(f"Whisper model '{self._model_name}' loaded successfully")
        except ImportError:
            logger.warning(
                "whisper package not installed. "
                "Install with: pip install openai-whisper. "
                "Falling back to stub behavior."
            )
        except Exception as e:
            logger.warning(f"Failed to load Whisper model '{self._model_name}': {e}")

    def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
        """Feed audio data and attempt transcription when buffer is sufficient."""
        self._audio_buffer.extend(audio_data)

        if not self._loaded or self._model is None:
            # Fall back to stub if model isn't available
            return []

        # Only attempt transcription when we have enough audio buffered
        if len(self._audio_buffer) < self._min_buffer_size:
            return []

        return self._transcribe_buffer(is_final=False)

    def finalize(self) -> list[TranscriptionSegment]:
        """Transcribe any remaining buffered audio."""
        if not self._loaded or self._model is None:
            if len(self._audio_buffer) > 0:
                self._audio_buffer.clear()
                return [
                    TranscriptionSegment(
                        text="",
                        is_final=True,
                        detected_language="unknown",
                    )
                ]
            return []

        if len(self._audio_buffer) == 0:
            return []

        return self._transcribe_buffer(is_final=True)

    def _transcribe_buffer(self, is_final: bool) -> list[TranscriptionSegment]:
        """Transcribe the current audio buffer using Whisper.

        Args:
            is_final: Whether this is the final segment.

        Returns:
            Transcription segments from the buffer content.
        """
        import numpy as np  # type: ignore[import-untyped]

        try:
            # Convert bytes to float32 numpy array (PCM 16-bit mono)
            audio_array = np.frombuffer(bytes(self._audio_buffer), dtype=np.int16)
            audio_float = audio_array.astype(np.float32) / 32768.0

            result = self._model.transcribe(  # type: ignore[union-attr]
                audio_float,
                language=None,  # Auto-detect (supports vi + en)
                fp16=False,
            )
            text = result.get("text", "").strip()

            # Extract detected language from Whisper result
            detected_language = result.get("language", "unknown")
            # Normalize: Whisper may return full language names or codes
            # Keep only known codes; default to "unknown" for unrecognized values
            if detected_language not in ("vi", "en"):
                # Whisper sometimes returns full names like "vietnamese" or "english"
                lang_map = {"vietnamese": "vi", "english": "en"}
                detected_language = lang_map.get(
                    detected_language.lower() if detected_language else "",
                    "unknown",
                )

            # Clear buffer after transcription
            self._audio_buffer.clear()

            if text:
                return [
                    TranscriptionSegment(
                        text=text,
                        is_final=is_final,
                        detected_language=detected_language,
                    )
                ]
            return []

        except Exception as e:
            logger.error(f"Whisper transcription error: {e}")
            self._audio_buffer.clear()
            return [
                TranscriptionSegment(
                    text="",
                    is_final=is_final,
                    detected_language="unknown",
                )
            ]

    def reset(self) -> None:
        """Reset the audio buffer."""
        self._audio_buffer.clear()


class TranscriptionService:
    """Service that orchestrates audio transcription via gRPC bidirectional streaming.

    Accepts audio chunks from the gRPC stream, delegates to a TranscriptionEngine,
    and yields AudioResult proto messages with partial/final transcription results.

    Registered in ServiceRegistry as 'transcription_service'.
    """

    def __init__(self, engine: TranscriptionEngine | None = None) -> None:
        """Initialize the TranscriptionService.

        Args:
            engine: The transcription engine to use. Defaults to StubTranscriptionEngine
                    if not provided (e.g., when Whisper is not available).
        """
        self._engine = engine or StubTranscriptionEngine()
        logger.info(
            f"TranscriptionService initialized with engine: "
            f"{type(self._engine).__name__}"
        )

    @property
    def engine(self) -> TranscriptionEngine:
        """Access the underlying transcription engine."""
        return self._engine

    def process_stream(
        self,
        request_iterator: Iterator[pb2.AudioChunk],
        context: grpc.ServicerContext,
    ) -> Generator[pb2.AudioResult, None, None]:
        """Process a bidirectional audio stream.

        Consumes AudioChunk messages from the gRPC stream, feeds them to the
        transcription engine, and yields AudioResult messages with transcription
        results (partial and final).

        Args:
            request_iterator: Iterator of incoming AudioChunk messages.
            context: The gRPC servicer context.

        Yields:
            AudioResult messages containing TranscriptionResult (partial or final).
        """
        logger.info("TranscriptionService: stream processing started")
        self._engine.reset()
        chunk_count = 0
        start_time = time.monotonic()

        try:
            for chunk in request_iterator:
                if not context.is_active():
                    logger.info("TranscriptionService: context cancelled, stopping")
                    break

                chunk_count += 1

                if chunk.is_final:
                    # Feed the last chunk data if present
                    if chunk.data:
                        partial_segments = self._engine.feed_chunk(chunk.data)
                        for segment in partial_segments:
                            if not segment.is_final:
                                yield self._make_result(segment)

                    # Finalize and emit final transcription
                    final_segments = self._engine.finalize()
                    for segment in final_segments:
                        yield self._make_result(segment)

                    # If finalize didn't produce a final segment, emit one
                    if not final_segments or not any(s.is_final for s in final_segments):
                        yield pb2.AudioResult(
                            transcription=pb2.TranscriptionResult(
                                text="",
                                is_final=True,
                                detected_language="unknown",
                            )
                        )
                else:
                    # Feed chunk to engine and emit any partial results
                    segments = self._engine.feed_chunk(chunk.data)
                    for segment in segments:
                        yield self._make_result(segment)

        except Exception as e:
            logger.error(f"TranscriptionService: error processing stream: {e}")
            # Emit an error indication as a final result
            yield pb2.AudioResult(
                transcription=pb2.TranscriptionResult(
                    text="",
                    is_final=True,
                    detected_language="unknown",
                )
            )

        elapsed_ms = int((time.monotonic() - start_time) * 1000)
        logger.info(
            f"TranscriptionService: stream complete. "
            f"Processed {chunk_count} chunks in {elapsed_ms}ms"
        )

    def _make_result(self, segment: TranscriptionSegment) -> pb2.AudioResult:
        """Convert a TranscriptionSegment to an AudioResult proto message.

        Args:
            segment: The transcription segment from the engine.

        Returns:
            An AudioResult proto with the transcription field set.
        """
        return pb2.AudioResult(
            transcription=pb2.TranscriptionResult(
                text=segment.text,
                is_final=segment.is_final,
                detected_language=segment.detected_language,
            )
        )

    def shutdown(self) -> None:
        """Shutdown the transcription service and release resources."""
        logger.info("TranscriptionService shut down")
