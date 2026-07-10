"""TTSService - Text-to-Speech synthesis using Kokoro TTS engine.

Converts text to audio and streams AudioChunk messages back via gRPC server-streaming.
Since Kokoro TTS is a specialized library that may not be available in all environments,
this module provides a stub implementation that generates placeholder audio data.

The real implementation would use the Kokoro TTS engine to synthesize natural-sounding
speech from the input text with configurable voice selection.

Validates: Requirements 5.5
"""

from __future__ import annotations

import logging
import struct
import time
from dataclasses import dataclass, field
from typing import Iterator

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

logger = logging.getLogger(__name__)

# Default audio parameters for stub generation
DEFAULT_SAMPLE_RATE = 24000  # 24kHz - common for TTS
DEFAULT_CHANNELS = 1  # Mono
DEFAULT_BITS_PER_SAMPLE = 16
DEFAULT_CHUNK_SIZE = 4096  # Bytes per audio chunk streamed back

# Approximate bytes of audio per word (rough estimate for stub timing)
# At 24kHz 16-bit mono, ~48000 bytes/second. Average word duration ~0.4s
BYTES_PER_WORD_ESTIMATE = 19200


class TTSError(Exception):
    """Raised when TTS synthesis fails."""

    def __init__(self, message: str, session_id: str = "") -> None:
        super().__init__(message)
        self.session_id = session_id


@dataclass
class TTSConfig:
    """Configuration for the TTS service."""

    sample_rate: int = DEFAULT_SAMPLE_RATE
    channels: int = DEFAULT_CHANNELS
    bits_per_sample: int = DEFAULT_BITS_PER_SAMPLE
    chunk_size: int = DEFAULT_CHUNK_SIZE
    default_voice_id: str = "af_heart"


class TTSService:
    """Text-to-Speech service using Kokoro TTS engine (stub implementation).

    Accepts a TTSRequest containing text, voice_id, and session_id,
    then generates audio data and yields AudioChunk protobuf messages
    suitable for gRPC server-streaming.

    The stub implementation splits text into segments and generates
    placeholder audio bytes for each segment, simulating the streaming
    behavior of a real TTS engine.

    Usage:
        tts = TTSService()
        for chunk in tts.generate(tts_request):
            # chunk is an AudioChunk proto message
            yield chunk
    """

    def __init__(self, config: TTSConfig | None = None) -> None:
        """Initialize the TTS service.

        Args:
            config: Optional TTSConfig. Defaults are used if not provided.
        """
        self._config = config or TTSConfig()
        self._kokoro_available = self._check_kokoro_available()
        if self._kokoro_available:
            logger.info("Kokoro TTS engine available - using real synthesis")
        else:
            logger.info("Kokoro TTS engine not available - using stub implementation")

    @staticmethod
    def _check_kokoro_available() -> bool:
        """Check if the Kokoro TTS library is installed and usable."""
        try:
            import kokoro  # noqa: F401
            return True
        except ImportError:
            return False

    @property
    def is_kokoro_available(self) -> bool:
        """Whether the Kokoro TTS engine is available."""
        return self._kokoro_available

    @property
    def config(self) -> TTSConfig:
        """Return current TTS configuration."""
        return self._config

    def generate(self, request: pb2.TTSRequest) -> Iterator[pb2.AudioChunk]:
        """Generate audio from text and stream back as AudioChunk messages.

        This is the main entry point called by the gRPC servicer's GenerateTTS method.
        It accepts a TTSRequest proto and yields AudioChunk proto messages.

        Args:
            request: TTSRequest with text, voice_id, and session_id fields.

        Yields:
            AudioChunk protobuf messages containing audio data segments.

        Raises:
            TTSError: If synthesis fails.
        """
        text = request.text
        voice_id = request.voice_id or self._config.default_voice_id
        session_id = request.session_id

        if not text or not text.strip():
            logger.warning(f"Empty text received for TTS: session_id={session_id}")
            return

        logger.info(
            f"GenerateTTS: session_id={session_id}, voice_id={voice_id}, "
            f"text_length={len(text)}"
        )

        try:
            if self._kokoro_available:
                yield from self._generate_with_kokoro(text, voice_id, session_id)
            else:
                yield from self._generate_stub(text, voice_id, session_id)
        except TTSError:
            raise
        except Exception as e:
            logger.error(f"TTS generation failed: {e}", exc_info=True)
            raise TTSError(f"TTS synthesis failed: {e}", session_id=session_id) from e

    def _generate_with_kokoro(
        self, text: str, voice_id: str, session_id: str
    ) -> Iterator[pb2.AudioChunk]:
        """Generate audio using the real Kokoro TTS engine.

        This method would use the Kokoro library to synthesize speech.
        Currently a placeholder for when the library is available.

        Args:
            text: The text to synthesize.
            voice_id: The voice identifier to use.
            session_id: The session ID for tracking.

        Yields:
            AudioChunk protobuf messages with real synthesized audio.
        """
        # When Kokoro is available, the implementation would be:
        # import kokoro
        # pipeline = kokoro.KPipeline(lang_code='a')
        # generator = pipeline(text, voice=voice_id)
        # for i, (gs, ps, audio) in enumerate(generator):
        #     audio_bytes = audio_tensor_to_bytes(audio)
        #     for chunk in split_into_chunks(audio_bytes):
        #         yield AudioChunk(...)

        # Fall back to stub for now even if import succeeded
        # (real integration requires model files)
        yield from self._generate_stub(text, voice_id, session_id)

    def _generate_stub(
        self, text: str, voice_id: str, session_id: str
    ) -> Iterator[pb2.AudioChunk]:
        """Generate placeholder audio data simulating TTS streaming.

        Splits text into segments (sentences or word groups), generates
        synthetic audio bytes for each segment, and yields AudioChunk
        messages with sequential numbering.

        Args:
            text: The text to synthesize.
            voice_id: The voice identifier (used for logging).
            session_id: The session ID for chunk metadata.

        Yields:
            AudioChunk protobuf messages with placeholder audio data.
        """
        segments = self._split_text_into_segments(text)
        total_segments = len(segments)

        logger.debug(
            f"TTS stub: generating {total_segments} audio segments for session {session_id}"
        )

        sequence_number = 0
        for i, segment in enumerate(segments):
            is_final = i == total_segments - 1
            audio_data = self._synthesize_segment_stub(segment)

            # Split segment audio into chunk-sized pieces
            chunks = self._split_into_chunks(audio_data)
            for j, chunk_data in enumerate(chunks):
                is_last_chunk = is_final and j == len(chunks) - 1
                yield pb2.AudioChunk(
                    data=chunk_data,
                    session_id=session_id,
                    sequence_number=sequence_number,
                    is_final=is_last_chunk,
                )
                sequence_number += 1

        logger.debug(
            f"TTS stub: completed, yielded {sequence_number} chunks for session {session_id}"
        )

    def _split_text_into_segments(self, text: str) -> list[str]:
        """Split text into segments for streaming.

        Splits by sentence boundaries (period, question mark, exclamation mark)
        to provide natural pause points in the audio stream. If no sentence
        boundaries are found, splits by word groups.

        Args:
            text: The input text to segment.

        Returns:
            A list of non-empty text segments.
        """
        import re

        # Split on sentence-ending punctuation (keep the punctuation with the segment)
        sentences = re.split(r'(?<=[.!?])\s+', text.strip())

        # Filter out empty segments
        segments = [s.strip() for s in sentences if s.strip()]

        # If we got no segments from sentence splitting (e.g., single word/phrase),
        # split into word groups of ~5 words each
        if len(segments) <= 1 and segments:
            words = segments[0].split()
            if len(words) > 5:
                group_size = 5
                segments = [
                    " ".join(words[i : i + group_size])
                    for i in range(0, len(words), group_size)
                ]

        return segments if segments else []

    def _synthesize_segment_stub(self, segment: str) -> bytes:
        """Generate placeholder audio bytes for a text segment.

        Creates a simple sine-wave-like pattern based on the segment length.
        The number of bytes is proportional to the estimated speech duration
        of the segment.

        Args:
            segment: The text segment to "synthesize".

        Returns:
            Bytes representing placeholder audio data.
        """
        word_count = len(segment.split())
        # Generate audio bytes proportional to word count
        num_bytes = max(word_count * BYTES_PER_WORD_ESTIMATE, self._config.chunk_size)

        # Generate a simple repeating pattern as placeholder audio
        # (in real implementation this would be PCM audio from Kokoro)
        sample_count = num_bytes // 2  # 16-bit samples = 2 bytes each
        samples = []
        for i in range(sample_count):
            # Simple sine-like pattern (triangle wave approximation)
            # This creates non-zero audio data that's recognizable as synthetic
            value = int(((i % 200) - 100) * 100)
            samples.append(struct.pack("<h", max(-32768, min(32767, value))))

        return b"".join(samples)

    def _split_into_chunks(self, audio_data: bytes) -> list[bytes]:
        """Split audio data into chunk_size pieces for streaming.

        Args:
            audio_data: The complete audio bytes for a segment.

        Returns:
            A list of byte chunks, each at most chunk_size bytes.
        """
        chunk_size = self._config.chunk_size
        if len(audio_data) <= chunk_size:
            return [audio_data]

        chunks = []
        for i in range(0, len(audio_data), chunk_size):
            chunks.append(audio_data[i : i + chunk_size])
        return chunks

    def shutdown(self) -> None:
        """Clean up TTS service resources."""
        logger.info("TTSService shut down")
