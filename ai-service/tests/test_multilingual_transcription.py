"""Property tests for multilingual transcription (Properties 1 and 2).

**Validates: Requirements 1.4, 1.5**

Property 2: Failed transcription never fabricates text
For any audio input that causes the transcription engine to fail (corrupt bytes, empty data,
model error), the resulting segment must have empty text and an error indication — the engine
must never return fabricated or hallucinated text content.

Uses Hypothesis to generate corrupt/empty audio inputs and verifies the result has empty text
and error indication (detected_language="unknown").
"""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock

import grpc
import pytest
from hypothesis import given, settings, assume
from hypothesis import strategies as st

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from audio.transcription import (
    TranscriptionEngine,
    TranscriptionSegment,
    TranscriptionService,
    WhisperTranscriptionEngine,
)

import ai_service_pb2 as pb2


@pytest.fixture(autouse=True)
def _disable_real_model_download(monkeypatch):
    """Unit tests must not download or initialize an STT model."""
    monkeypatch.setattr(
        WhisperTranscriptionEngine,
        "_try_load_model",
        lambda self: None,
    )


@pytest.fixture(scope="module", autouse=True)
def _warm_whisper_engine_init():
    """Pay the process-wide lazy init of WhisperTranscriptionEngine once,
    outside any Hypothesis-timed example (independent of test order)."""
    original = WhisperTranscriptionEngine._try_load_model
    WhisperTranscriptionEngine._try_load_model = lambda self: None
    try:
        WhisperTranscriptionEngine(model_name="base")
    finally:
        WhisperTranscriptionEngine._try_load_model = original


# ============================================================
# Custom Engines for Testing
# ============================================================


class FailingEngine(TranscriptionEngine):
    """Engine that always raises an exception on feed_chunk.

    Simulates a transcription engine that encounters unrecoverable errors
    (model crash, corrupt state, etc.) for every audio input.
    """

    def __init__(self, error_message: str = "Transcription engine failure"):
        self._error_message = error_message

    def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
        raise RuntimeError(self._error_message)

    def finalize(self) -> list[TranscriptionSegment]:
        raise RuntimeError(self._error_message)

    def reset(self) -> None:
        pass


# ============================================================
# Hypothesis Strategies
# ============================================================

# Strategy for corrupt byte sequences of varying sizes
corrupt_bytes_strategy = st.one_of(
    # Empty bytes
    st.just(b""),
    # Very short random bytes (1-10 bytes)
    st.binary(min_size=1, max_size=10),
    # Medium random bytes (11-1000 bytes)
    st.binary(min_size=11, max_size=1000),
    # Larger random bytes (1001-10000 bytes)
    st.binary(min_size=1001, max_size=10000),
    # All zeros (silence-like but too short for valid audio)
    st.integers(min_value=1, max_value=5000).map(lambda n: b"\x00" * n),
    # All 0xFF (max amplitude noise)
    st.integers(min_value=1, max_value=5000).map(lambda n: b"\xff" * n),
    # Repeated pattern bytes
    st.binary(min_size=1, max_size=4).flatmap(
        lambda pattern: st.integers(min_value=1, max_value=1000).map(
            lambda n: (pattern * n)[:5000]
        )
    ),
)

# Strategy for lists of corrupt audio chunks (simulating a stream)
corrupt_chunks_strategy = st.lists(
    corrupt_bytes_strategy,
    min_size=1,
    max_size=5,
)

# Strategy for error messages that a failing engine might produce
error_message_strategy = st.one_of(
    st.just("Model not loaded"),
    st.just("CUDA out of memory"),
    st.just("Audio decode error"),
    st.just("Corrupt model weights"),
    st.text(min_size=1, max_size=100),
)


# ============================================================
# Property Tests - Property 2: Failed Transcription Safety
# ============================================================


class TestFailedTranscriptionNeverFabricates:
    """Property 2: Failed transcription never fabricates text.

    **Validates: Requirements 1.5**

    For any audio input that causes the transcription engine to fail (corrupt bytes,
    empty data, model error), the resulting segment must have empty text and an error
    indication — the engine must never return fabricated or hallucinated text content.
    """

    @given(
        audio_data=corrupt_bytes_strategy,
        error_msg=error_message_strategy,
    )
    @settings(max_examples=100, deadline=None)
    def test_failing_engine_via_service_never_fabricates(
        self,
        audio_data: bytes,
        error_msg: str,
    ):
        """When a FailingEngine raises on feed_chunk, TranscriptionService must
        emit a result with empty text and detected_language='unknown'.

        **Validates: Requirements 1.5**
        """
        assume(len(audio_data) > 0)  # Need non-empty data to trigger feed_chunk

        engine = FailingEngine(error_message=error_msg)
        service = TranscriptionService(engine=engine)

        context = MagicMock(spec=grpc.ServicerContext)
        context.is_active.return_value = True

        chunks = [
            pb2.AudioChunk(
                data=audio_data,
                session_id="test-session",
                sequence_number=0,
                is_final=False,
            ),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # The service must produce at least one result indicating the error
        assert len(results) >= 1, "Service must emit at least one result on engine failure"

        # Every result must have empty text (no fabricated content)
        for result in results:
            assert result.HasField("transcription"), "Result must have transcription field"
            assert result.transcription.text == "", (
                f"Failed transcription must have empty text, got: '{result.transcription.text}'"
            )
            assert result.transcription.detected_language == "unknown", (
                f"Failed transcription must have detected_language='unknown', "
                f"got: '{result.transcription.detected_language}'"
            )

    @given(audio_data=corrupt_bytes_strategy)
    @settings(max_examples=100, deadline=None)
    def test_whisper_engine_unloaded_feed_never_fabricates(
        self,
        audio_data: bytes,
    ):
        """When WhisperTranscriptionEngine has no model loaded, feed_chunk must
        never produce non-empty text segments.

        **Validates: Requirements 1.5**
        """
        engine = WhisperTranscriptionEngine(model_name="base")

        # This test is only meaningful if pywhispercpp / GGML weights are not available
        assume(not engine._loaded)

        segments = engine.feed_chunk(audio_data)

        # Without a loaded model, feed_chunk returns empty list
        # It must NEVER return segments with non-empty text
        for segment in segments:
            assert segment.text == "", (
                f"Unloaded engine must not fabricate text on feed_chunk, "
                f"got: '{segment.text}'"
            )

    # deadline=None (as in the feed test above): each example builds a real
    # WhisperTranscriptionEngine (StreamConfig, VAD, device probe). The very
    # first construction in a process pays ~2s of one-off lazy init and later
    # ones ~60-100ms, so Hypothesis' default 200ms deadline failed only when
    # this test happened to be first / the machine was loaded (FlakyFailure
    # "Unreliable test timings"). The property under test is the output, not
    # latency; _warm_whisper_engine_init also takes the one-off cost upfront.
    @given(audio_chunks=corrupt_chunks_strategy)
    @settings(max_examples=100, deadline=None)
    def test_whisper_engine_unloaded_finalize_never_fabricates(
        self,
        audio_chunks: list[bytes],
    ):
        """When WhisperTranscriptionEngine has no model loaded, finalize must
        return segments with empty text and detected_language='unknown' after
        feeding corrupt data.

        **Validates: Requirements 1.5**
        """
        engine = WhisperTranscriptionEngine(model_name="base")

        # This test is only meaningful if pywhispercpp / GGML weights are not available
        assume(not engine._loaded)

        # Feed all chunks
        has_data = False
        for chunk in audio_chunks:
            if len(chunk) > 0:
                has_data = True
            engine.feed_chunk(chunk)

        # Finalize
        segments = engine.finalize()

        if has_data:
            # If data was fed, finalize should produce a segment with empty text
            assert len(segments) >= 1, (
                "Unloaded engine must produce at least one segment on finalize after data fed"
            )
            for segment in segments:
                assert segment.text == "", (
                    f"Unloaded engine finalize must not fabricate text, got: '{segment.text}'"
                )
                assert segment.detected_language == "unknown", (
                    f"Unloaded engine finalize must have detected_language='unknown', "
                    f"got: '{segment.detected_language}'"
                )
                assert segment.is_final is True, (
                    "Unloaded engine finalize segment must be marked is_final=True"
                )
        else:
            # No data fed means nothing to finalize
            for segment in segments:
                assert segment.text == "", (
                    f"Unloaded engine must not fabricate text, got: '{segment.text}'"
                )

    @given(
        audio_data=corrupt_bytes_strategy,
        error_msg=error_message_strategy,
    )
    @settings(max_examples=100)
    def test_failing_engine_finalize_via_service_never_fabricates(
        self,
        audio_data: bytes,
        error_msg: str,
    ):
        """When a FailingEngine raises on both feed_chunk and finalize,
        TranscriptionService must still emit results with empty text.

        **Validates: Requirements 1.5**
        """
        engine = FailingEngine(error_message=error_msg)
        service = TranscriptionService(engine=engine)

        context = MagicMock(spec=grpc.ServicerContext)
        context.is_active.return_value = True

        # Send a final chunk to trigger both feed_chunk (for data) and finalize
        chunks = [
            pb2.AudioChunk(
                data=audio_data if len(audio_data) > 0 else b"\x00",
                session_id="test-session",
                sequence_number=0,
                is_final=True,
            ),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # Must produce at least one result
        assert len(results) >= 1, "Service must emit at least one result on engine failure"

        # All results must have empty text (no fabrication)
        for result in results:
            assert result.HasField("transcription"), "Result must have transcription field"
            assert result.transcription.text == "", (
                f"Failed transcription must have empty text, got: '{result.transcription.text}'"
            )
            assert result.transcription.detected_language == "unknown", (
                f"Failed transcription must have detected_language='unknown', "
                f"got: '{result.transcription.detected_language}'"
            )
