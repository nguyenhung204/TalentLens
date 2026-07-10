"""Tests for TTSService - Text-to-Speech synthesis using Kokoro TTS engine.

Validates: Requirements 5.5
"""

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

# Add src path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from tts_service import (
    TTSConfig,
    TTSError,
    TTSService,
    BYTES_PER_WORD_ESTIMATE,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_SAMPLE_RATE,
)

# Add generated proto path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))
import ai_service_pb2 as pb2


def make_tts_request(text: str, voice_id: str = "", session_id: str = "sess-1") -> pb2.TTSRequest:
    """Helper to create a TTSRequest protobuf message."""
    return pb2.TTSRequest(text=text, voice_id=voice_id, session_id=session_id)


class TestTTSServiceInit:
    """Test TTSService initialization."""

    def test_default_init(self):
        """Service initializes with default config when Kokoro is unavailable."""
        service = TTSService()
        assert service.config.sample_rate == DEFAULT_SAMPLE_RATE
        assert service.config.chunk_size == DEFAULT_CHUNK_SIZE
        assert service.config.default_voice_id == "af_heart"
        assert service.config.channels == 1
        assert service.config.bits_per_sample == 16

    def test_custom_config(self):
        """Service accepts custom TTSConfig."""
        config = TTSConfig(
            sample_rate=16000,
            channels=2,
            bits_per_sample=8,
            chunk_size=2048,
            default_voice_id="custom_voice",
        )
        service = TTSService(config=config)
        assert service.config.sample_rate == 16000
        assert service.config.channels == 2
        assert service.config.bits_per_sample == 8
        assert service.config.chunk_size == 2048
        assert service.config.default_voice_id == "custom_voice"

    def test_kokoro_not_available(self):
        """Without kokoro installed, service uses stub mode."""
        service = TTSService()
        assert service.is_kokoro_available is False

    @patch("tts_service.TTSService._check_kokoro_available", return_value=True)
    def test_kokoro_available(self, mock_check):
        """When kokoro is installed, service reports availability."""
        service = TTSService()
        assert service.is_kokoro_available is True

    def test_shutdown(self):
        """shutdown() completes without error."""
        service = TTSService()
        service.shutdown()  # Should not raise


class TestTTSServiceGenerate:
    """Test the generate() method for streaming audio chunks."""

    @pytest.fixture
    def service(self):
        return TTSService()

    def test_generate_returns_iterator(self, service):
        """generate() returns an iterator of AudioChunk messages."""
        request = make_tts_request("Hello world")
        chunks = list(service.generate(request))
        assert len(chunks) > 0
        for chunk in chunks:
            assert isinstance(chunk, pb2.AudioChunk)

    def test_generate_empty_text_yields_nothing(self, service):
        """generate() with empty text yields no chunks."""
        request = make_tts_request("")
        chunks = list(service.generate(request))
        assert len(chunks) == 0

    def test_generate_whitespace_only_yields_nothing(self, service):
        """generate() with whitespace-only text yields no chunks."""
        request = make_tts_request("   \n\t  ")
        chunks = list(service.generate(request))
        assert len(chunks) == 0

    def test_generate_single_word(self, service):
        """generate() handles a single word correctly."""
        request = make_tts_request("Hello")
        chunks = list(service.generate(request))
        assert len(chunks) >= 1
        # Last chunk should be marked final
        assert chunks[-1].is_final is True

    def test_generate_simple_sentence(self, service):
        """generate() produces chunks for a simple sentence."""
        request = make_tts_request("Hello, how are you today?")
        chunks = list(service.generate(request))
        assert len(chunks) >= 1
        # All chunks should have non-empty data
        for chunk in chunks:
            assert len(chunk.data) > 0

    def test_generate_multi_sentence(self, service):
        """generate() handles multiple sentences with streaming."""
        text = "This is the first sentence. This is the second sentence. And a third one!"
        request = make_tts_request(text)
        chunks = list(service.generate(request))
        assert len(chunks) >= 3  # At least one chunk per sentence

    def test_generate_preserves_session_id(self, service):
        """All generated chunks carry the correct session_id."""
        request = make_tts_request("Some text", session_id="my-session-123")
        chunks = list(service.generate(request))
        for chunk in chunks:
            assert chunk.session_id == "my-session-123"

    def test_generate_sequential_numbering(self, service):
        """Chunks have sequential sequence_number starting from 0."""
        request = make_tts_request("Hello world. This is a test sentence. Third one here.")
        chunks = list(service.generate(request))
        for i, chunk in enumerate(chunks):
            assert chunk.sequence_number == i

    def test_generate_only_last_chunk_is_final(self, service):
        """Only the very last chunk in the stream is marked is_final=True."""
        request = make_tts_request("First sentence. Second sentence. Third sentence.")
        chunks = list(service.generate(request))
        assert len(chunks) > 1
        for chunk in chunks[:-1]:
            assert chunk.is_final is False
        assert chunks[-1].is_final is True

    def test_generate_uses_default_voice_when_empty(self, service):
        """When voice_id is empty, the default voice is used (no error)."""
        request = make_tts_request("Test text", voice_id="")
        chunks = list(service.generate(request))
        assert len(chunks) > 0

    def test_generate_with_custom_voice(self, service):
        """generate() accepts a custom voice_id without error."""
        request = make_tts_request("Test text", voice_id="en_male_2")
        chunks = list(service.generate(request))
        assert len(chunks) > 0

    def test_generate_chunk_data_size_within_limit(self, service):
        """Each chunk's data should not exceed the configured chunk_size."""
        request = make_tts_request(
            "This is a longer text to ensure chunking works correctly across boundaries."
        )
        chunks = list(service.generate(request))
        for chunk in chunks:
            assert len(chunk.data) <= service.config.chunk_size

    def test_generate_longer_text_produces_more_chunks(self, service):
        """Longer text produces proportionally more audio chunks."""
        short_request = make_tts_request("Hello.")
        long_request = make_tts_request(
            "This is a much longer piece of text that should generate more audio data "
            "because it contains many more words and sentences. It should be significantly "
            "longer than the short text above."
        )
        short_chunks = list(service.generate(short_request))
        long_chunks = list(service.generate(long_request))
        assert len(long_chunks) > len(short_chunks)


class TestTTSServiceTextSegmentation:
    """Test the text splitting logic."""

    @pytest.fixture
    def service(self):
        return TTSService()

    def test_split_single_sentence(self, service):
        """Single sentence results in one segment."""
        segments = service._split_text_into_segments("Hello world.")
        assert len(segments) == 1
        assert segments[0] == "Hello world."

    def test_split_multiple_sentences(self, service):
        """Multiple sentences are split into separate segments."""
        text = "First sentence. Second sentence. Third sentence."
        segments = service._split_text_into_segments(text)
        assert len(segments) == 3
        assert segments[0] == "First sentence."
        assert segments[1] == "Second sentence."
        assert segments[2] == "Third sentence."

    def test_split_question_marks(self, service):
        """Splits on question marks."""
        text = "How are you? I am fine. What about you?"
        segments = service._split_text_into_segments(text)
        assert len(segments) == 3

    def test_split_exclamation_marks(self, service):
        """Splits on exclamation marks."""
        text = "Wow! That is great! Indeed."
        segments = service._split_text_into_segments(text)
        assert len(segments) == 3

    def test_split_long_phrase_no_punctuation(self, service):
        """Long phrase without sentence punctuation splits into word groups."""
        text = "one two three four five six seven eight nine ten eleven twelve"
        segments = service._split_text_into_segments(text)
        # Should split into groups of ~5 words
        assert len(segments) >= 2
        for seg in segments:
            words = seg.split()
            assert len(words) <= 5

    def test_split_short_phrase_no_punctuation(self, service):
        """Short phrase without punctuation stays as one segment."""
        text = "hello world"
        segments = service._split_text_into_segments(text)
        assert len(segments) == 1
        assert segments[0] == "hello world"

    def test_split_empty_string(self, service):
        """Empty string returns empty list."""
        segments = service._split_text_into_segments("")
        assert segments == []

    def test_split_whitespace_only(self, service):
        """Whitespace-only string returns empty list."""
        segments = service._split_text_into_segments("   ")
        assert segments == []


class TestTTSServiceAudioGeneration:
    """Test the audio synthesis stub."""

    @pytest.fixture
    def service(self):
        return TTSService()

    def test_synthesize_segment_returns_bytes(self, service):
        """_synthesize_segment_stub returns bytes data."""
        result = service._synthesize_segment_stub("hello world")
        assert isinstance(result, bytes)
        assert len(result) > 0

    def test_synthesize_segment_proportional_to_words(self, service):
        """Longer segments produce more audio bytes."""
        short = service._synthesize_segment_stub("hello")
        long = service._synthesize_segment_stub("hello world this is a longer segment with words")
        assert len(long) > len(short)

    def test_split_into_chunks_single_small_chunk(self, service):
        """Data smaller than chunk_size stays as one chunk."""
        data = b"\x00" * 100
        chunks = service._split_into_chunks(data)
        assert len(chunks) == 1
        assert chunks[0] == data

    def test_split_into_chunks_large_data(self, service):
        """Data larger than chunk_size is split into multiple chunks."""
        data = b"\x00" * (service.config.chunk_size * 3 + 100)
        chunks = service._split_into_chunks(data)
        assert len(chunks) == 4
        # First three should be full chunk_size
        for i in range(3):
            assert len(chunks[i]) == service.config.chunk_size
        # Last chunk is the remainder
        assert len(chunks[3]) == 100


class TestTTSServiceRegistration:
    """Test that TTSService integrates with ServiceRegistry."""

    def test_register_in_service_registry(self):
        """TTSService can be registered in ServiceRegistry."""
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = TTSService()
        registry.register("tts_service", service)
        assert registry.tts_service is service

    def test_servicer_delegates_to_tts_service(self):
        """AIServiceServicer delegates GenerateTTS to registered TTSService."""
        from infrastructure.service_registry import ServiceRegistry
        from ai_servicer import AIServiceServicer

        registry = ServiceRegistry()
        tts = TTSService()
        registry.register("tts_service", tts)

        servicer = AIServiceServicer(registry)
        request = make_tts_request("Hello world.", session_id="test-session")

        # Mock context
        context = MagicMock()
        chunks = list(servicer.GenerateTTS(request, context))

        assert len(chunks) > 0
        for chunk in chunks:
            assert isinstance(chunk, pb2.AudioChunk)
            assert chunk.session_id == "test-session"
        assert chunks[-1].is_final is True

    def test_shutdown_via_registry(self):
        """ServiceRegistry.shutdown() calls TTSService.shutdown()."""
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = TTSService()
        registry.register("tts_service", service)
        registry.shutdown()  # Should not raise


class TestTTSError:
    """Test TTSError exception."""

    def test_tts_error_message(self):
        """TTSError stores message and session_id."""
        error = TTSError("synthesis failed", session_id="sess-123")
        assert str(error) == "synthesis failed"
        assert error.session_id == "sess-123"

    def test_tts_error_default_session_id(self):
        """TTSError has empty session_id by default."""
        error = TTSError("error")
        assert error.session_id == ""
