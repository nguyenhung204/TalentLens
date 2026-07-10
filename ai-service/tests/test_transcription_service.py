"""Tests for the TranscriptionService and transcription engines.

Validates:
- StubTranscriptionEngine accumulates chunks and emits partials/finals correctly
- WhisperTranscriptionEngine handles missing model gracefully
- TranscriptionService orchestrates gRPC bidirectional streaming
- TranscriptionService emits partial results as they become available
- TranscriptionService emits final transcript when is_final=True chunk received
- Service registered in ServiceRegistry as 'transcription_service'

Requirements validated: 5.3, 5.4
"""

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import grpc
import pytest

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from audio.transcription import (
    StubTranscriptionEngine,
    TranscriptionEngine,
    TranscriptionSegment,
    TranscriptionService,
    WhisperTranscriptionEngine,
)

import ai_service_pb2 as pb2


class TestStubTranscriptionEngine:
    """Tests for the StubTranscriptionEngine."""

    def test_feed_chunk_accumulates_data(self):
        """Engine should track chunk count and total bytes."""
        engine = StubTranscriptionEngine(partial_interval=3)
        segments = engine.feed_chunk(b"\x00" * 100)
        # Not at interval yet, no partials
        assert segments == []

    def test_feed_chunk_emits_partial_at_interval(self):
        """Engine should emit a partial transcription every N chunks."""
        engine = StubTranscriptionEngine(partial_interval=2)

        # First chunk - no partial
        segments = engine.feed_chunk(b"\x00" * 50)
        assert segments == []

        # Second chunk - at interval, should emit partial
        segments = engine.feed_chunk(b"\x01" * 50)
        assert len(segments) == 1
        assert segments[0].is_final is False
        assert "2 chunks" in segments[0].text
        assert "100 bytes" in segments[0].text

    def test_feed_chunk_emits_multiple_partials(self):
        """Engine should emit partials at every interval."""
        engine = StubTranscriptionEngine(partial_interval=1)

        # Every chunk should produce a partial
        for i in range(3):
            segments = engine.feed_chunk(b"\x00" * 10)
            assert len(segments) == 1
            assert segments[0].is_final is False

    def test_finalize_emits_final_segment(self):
        """finalize() should emit a final transcription with byte summary."""
        engine = StubTranscriptionEngine()
        engine.feed_chunk(b"\x00" * 200)
        engine.feed_chunk(b"\x01" * 300)

        segments = engine.finalize()
        assert len(segments) == 1
        assert segments[0].is_final is True
        assert "2 chunks" in segments[0].text
        assert "500 bytes" in segments[0].text

    def test_finalize_empty_returns_empty(self):
        """finalize() with no data should return empty list."""
        engine = StubTranscriptionEngine()
        segments = engine.finalize()
        assert segments == []

    def test_reset_clears_state(self):
        """reset() should clear accumulated state."""
        engine = StubTranscriptionEngine()
        engine.feed_chunk(b"\x00" * 100)
        engine.reset()

        # After reset, finalize should return empty
        segments = engine.finalize()
        assert segments == []

    def test_default_partial_interval(self):
        """Default partial interval should be 5."""
        engine = StubTranscriptionEngine()
        # Feed 4 chunks - no partials
        for _ in range(4):
            segments = engine.feed_chunk(b"\x00" * 10)
            assert segments == []

        # 5th chunk should emit partial
        segments = engine.feed_chunk(b"\x00" * 10)
        assert len(segments) == 1
        assert segments[0].is_final is False


class TestWhisperTranscriptionEngine:
    """Tests for the WhisperTranscriptionEngine (graceful degradation)."""

    def test_init_without_whisper_installed(self):
        """Engine should initialize gracefully when whisper is not installed."""
        # Whisper likely not installed in test environment
        engine = WhisperTranscriptionEngine(model_name="tiny")
        # Should not crash; loaded status depends on whisper availability
        assert isinstance(engine, TranscriptionEngine)

    def test_feed_chunk_without_model(self):
        """feed_chunk should return empty when model is not loaded."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        if not engine._loaded:
            segments = engine.feed_chunk(b"\x00" * 1000)
            assert segments == []

    def test_finalize_without_model_returns_message(self):
        """finalize should return empty segment with detected_language='unknown' when model is not available."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        if not engine._loaded:
            # Feed some data so there's something to finalize
            engine.feed_chunk(b"\x00" * 1000)
            segments = engine.finalize()
            assert len(segments) == 1
            assert segments[0].is_final is True
            assert segments[0].text == ""
            assert segments[0].detected_language == "unknown"

    def test_finalize_empty_buffer_without_model(self):
        """finalize with empty buffer should return empty."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        if not engine._loaded:
            segments = engine.finalize()
            assert segments == []

    def test_reset_clears_buffer(self):
        """reset() should clear the audio buffer."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        engine.feed_chunk(b"\x00" * 1000)
        engine.reset()
        assert len(engine._audio_buffer) == 0


class TestTranscriptionService:
    """Tests for the TranscriptionService gRPC stream processing."""

    @pytest.fixture
    def context(self):
        """Create a mock gRPC context."""
        ctx = MagicMock(spec=grpc.ServicerContext)
        ctx.is_active.return_value = True
        return ctx

    @pytest.fixture
    def service(self):
        """Create a TranscriptionService with stub engine."""
        return TranscriptionService(engine=StubTranscriptionEngine(partial_interval=2))

    def test_process_stream_emits_partial_results(self, service, context):
        """process_stream should emit partial TranscriptionResults during streaming."""
        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x01" * 100, session_id="s1", sequence_number=1, is_final=False),
            pb2.AudioChunk(data=b"\x02" * 100, session_id="s1", sequence_number=2, is_final=True),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # With partial_interval=2, chunk #2 should produce a partial
        # Final chunk should trigger finalize
        partial_results = [
            r for r in results
            if r.HasField("transcription") and not r.transcription.is_final
        ]
        final_results = [
            r for r in results
            if r.HasField("transcription") and r.transcription.is_final
        ]

        assert len(partial_results) >= 1
        assert len(final_results) >= 1

    def test_process_stream_emits_final_on_is_final_chunk(self, service, context):
        """process_stream should emit a final transcription when is_final=True chunk arrives."""
        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x01" * 100, session_id="s1", sequence_number=1, is_final=True),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # Should have at least one final transcription
        final_results = [
            r for r in results
            if r.HasField("transcription") and r.transcription.is_final
        ]
        assert len(final_results) >= 1
        # The final result text should be non-empty (stub produces summary)
        assert final_results[-1].transcription.text != ""

    def test_process_stream_single_final_chunk(self, service, context):
        """A single final chunk should still produce a final transcription."""
        chunks = [
            pb2.AudioChunk(data=b"\x00" * 50, session_id="s1", sequence_number=0, is_final=True),
        ]

        results = list(service.process_stream(iter(chunks), context))

        final_results = [
            r for r in results
            if r.HasField("transcription") and r.transcription.is_final
        ]
        assert len(final_results) >= 1

    def test_process_stream_empty_iterator(self, service, context):
        """Empty stream should produce no results."""
        results = list(service.process_stream(iter([]), context))
        assert results == []

    def test_process_stream_respects_cancelled_context(self, context):
        """process_stream should stop when context is cancelled."""
        context.is_active.return_value = False
        service = TranscriptionService(engine=StubTranscriptionEngine())

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=i, is_final=False)
            for i in range(10)
        ]

        results = list(service.process_stream(iter(chunks), context))
        # Should stop immediately since context is not active
        assert results == []

    def test_process_stream_with_custom_engine(self, context):
        """process_stream should use the provided engine."""

        class CountingEngine(TranscriptionEngine):
            def __init__(self):
                self.chunks_fed = 0
                self.finalized = False

            def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
                self.chunks_fed += 1
                return [TranscriptionSegment(text=f"chunk_{self.chunks_fed}", is_final=False)]

            def finalize(self) -> list[TranscriptionSegment]:
                self.finalized = True
                return [TranscriptionSegment(text="done", is_final=True)]

            def reset(self) -> None:
                self.chunks_fed = 0
                self.finalized = False

        engine = CountingEngine()
        service = TranscriptionService(engine=engine)

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 50, session_id="s1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x01" * 50, session_id="s1", sequence_number=1, is_final=False),
            pb2.AudioChunk(data=b"\x02" * 50, session_id="s1", sequence_number=2, is_final=True),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # Engine should have been fed 3 chunks (2 non-final + 1 final's data)
        assert engine.chunks_fed == 3
        assert engine.finalized is True

        # Should have partial results from each non-final chunk + final chunk data + finalize
        transcription_results = [r for r in results if r.HasField("transcription")]
        assert len(transcription_results) >= 3

        # Last should be final
        final_results = [r for r in transcription_results if r.transcription.is_final]
        assert len(final_results) >= 1
        assert final_results[-1].transcription.text == "done"

    def test_process_stream_handles_engine_error(self, context):
        """process_stream should emit empty error transcription with detected_language='unknown' if engine throws."""

        class FailingEngine(TranscriptionEngine):
            def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
                raise RuntimeError("Engine exploded")

            def finalize(self) -> list[TranscriptionSegment]:
                return []

            def reset(self) -> None:
                pass

        service = TranscriptionService(engine=FailingEngine())

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 50, session_id="s1", sequence_number=0, is_final=False),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # Should get an error result with empty text and detected_language="unknown"
        assert len(results) == 1
        assert results[0].HasField("transcription")
        assert results[0].transcription.is_final is True
        assert results[0].transcription.text == ""
        assert results[0].transcription.detected_language == "unknown"

    def test_default_engine_is_stub(self):
        """TranscriptionService without engine should use StubTranscriptionEngine."""
        service = TranscriptionService()
        assert isinstance(service.engine, StubTranscriptionEngine)

    def test_engine_property(self):
        """engine property should return the configured engine."""
        engine = StubTranscriptionEngine(partial_interval=10)
        service = TranscriptionService(engine=engine)
        assert service.engine is engine

    def test_shutdown(self):
        """shutdown() should not raise."""
        service = TranscriptionService()
        service.shutdown()  # Should not raise


class TestTranscriptionServiceRegistration:
    """Tests for TranscriptionService registration in ServiceRegistry."""

    def test_register_in_service_registry(self):
        """TranscriptionService should be registerable as 'transcription_service'."""
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = TranscriptionService()
        registry.register("transcription_service", service)

        assert registry.transcription_service is service
        assert registry.get("transcription_service") is service

    def test_servicer_delegates_to_transcription_service(self, ):
        """AIServiceServicer.StreamAudio should delegate to registered transcription_service."""
        from infrastructure.service_registry import ServiceRegistry
        from ai_servicer import AIServiceServicer

        engine = StubTranscriptionEngine(partial_interval=1)
        service = TranscriptionService(engine=engine)

        registry = ServiceRegistry()
        registry.register("transcription_service", service)

        servicer = AIServiceServicer(registry)
        context = MagicMock(spec=grpc.ServicerContext)
        context.is_active.return_value = True

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x01" * 100, session_id="s1", sequence_number=1, is_final=True),
        ]

        results = list(servicer.StreamAudio(iter(chunks), context))

        # Should have transcription results (not the old stub behavior)
        transcription_results = [r for r in results if r.HasField("transcription")]
        assert len(transcription_results) >= 1

        # Should have a final transcription
        final_results = [
            r for r in transcription_results if r.transcription.is_final
        ]
        assert len(final_results) >= 1
