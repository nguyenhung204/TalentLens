"""Unit tests for AudioAssemblerService.

Tests audio chunk accumulation, MinIO upload with retries,
event publishing, and error handling.

Requirements validated: 5.2, 15.3
"""

from __future__ import annotations

import os
import sys
import tempfile
from unittest.mock import MagicMock, patch, call

import pytest

# Add source and generated paths
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "generated", "python"))

from audio.assembler import (
    AudioAssemblerService,
    AudioAssemblyState,
    AudioAssemblyResult,
    AudioAssemblyError,
    AUDIO_ASSEMBLED_TOPIC,
    AUDIO_ASSEMBLY_FAILED_TOPIC,
    MAX_UPLOAD_RETRIES,
)


@pytest.fixture(autouse=True)
def _synchronous_assembly(monkeypatch):
    """Default: offline STT off, so finish_assembly publishes synchronously.

    Background offline STT is covered explicitly in TestBackgroundOfflineStt.
    """
    monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "0")


@pytest.fixture
def mock_minio():
    """Create a mock MinIO client."""
    return MagicMock()


@pytest.fixture
def mock_kafka_producer():
    """Create a mock Kafka producer."""
    producer = MagicMock()
    producer.publish = MagicMock()
    return producer


@pytest.fixture
def assembler(mock_minio, mock_kafka_producer):
    """Create an AudioAssemblerService with mocked dependencies."""
    return AudioAssemblerService(
        minio_client=mock_minio,
        kafka_producer=mock_kafka_producer,
        bucket_name="interview-platform",
    )


class TestBeginAssembly:
    """Tests for begin_assembly: creates a temp file and initializes state."""

    def test_creates_temp_file(self, assembler):
        """begin_assembly creates a temporary file on disk."""
        state = assembler.begin_assembly(
            session_id="sess-123",
            question_id="q-1",
            user_id="user-abc",
        )
        try:
            assert os.path.exists(state.temp_file_path)
            assert state.temp_file_path.endswith(".wav")
        finally:
            os.unlink(state.temp_file_path)

    def test_initial_state_values(self, assembler):
        """begin_assembly returns state with correct initial values."""
        state = assembler.begin_assembly(
            session_id="sess-123",
            question_id="q-1",
            user_id="user-abc",
        )
        try:
            assert state.session_id == "sess-123"
            assert state.question_id == "q-1"
            assert state.user_id == "user-abc"
            assert state.total_bytes_written == 0
            assert state.chunk_count == 0
            assert state.completed is False
            assert state.minio_path is None
            assert state.started_at > 0
        finally:
            os.unlink(state.temp_file_path)

    def test_temp_file_prefix_contains_session_id(self, assembler):
        """Temp file name contains the session ID for debugging."""
        state = assembler.begin_assembly(
            session_id="my-session",
            question_id="q-2",
            user_id="user-xyz",
        )
        try:
            filename = os.path.basename(state.temp_file_path)
            assert "audio_my-session" in filename
        finally:
            os.unlink(state.temp_file_path)


class TestAppendChunk:
    """Tests for append_chunk: writes audio data to the temp file."""

    def test_appends_data_to_file(self, assembler):
        """append_chunk writes binary data to the temp file."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        try:
            chunk = b"\x00\x01\x02\x03" * 100
            state = assembler.append_chunk(state, chunk)

            with open(state.temp_file_path, "rb") as f:
                content = f.read()
            assert content == chunk
        finally:
            os.unlink(state.temp_file_path)

    def test_multiple_appends_accumulate(self, assembler):
        """Multiple append_chunk calls accumulate data in order."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        try:
            chunk1 = b"AAAA"
            chunk2 = b"BBBB"
            chunk3 = b"CCCC"

            state = assembler.append_chunk(state, chunk1)
            state = assembler.append_chunk(state, chunk2)
            state = assembler.append_chunk(state, chunk3)

            with open(state.temp_file_path, "rb") as f:
                content = f.read()
            assert content == b"AAAABBBBCCCC"
        finally:
            os.unlink(state.temp_file_path)

    def test_updates_counters(self, assembler):
        """append_chunk increments byte count and chunk count."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        try:
            state = assembler.append_chunk(state, b"12345")
            assert state.total_bytes_written == 5
            assert state.chunk_count == 1

            state = assembler.append_chunk(state, b"678")
            assert state.total_bytes_written == 8
            assert state.chunk_count == 2
        finally:
            os.unlink(state.temp_file_path)

    def test_empty_chunk_is_noop(self, assembler):
        """append_chunk with empty bytes does nothing."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        try:
            state = assembler.append_chunk(state, b"")
            assert state.total_bytes_written == 0
            assert state.chunk_count == 0
        finally:
            os.unlink(state.temp_file_path)

    def test_raises_if_completed(self, assembler, mock_minio):
        """append_chunk raises AudioAssemblyError if assembly is already completed."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        try:
            state = assembler.append_chunk(state, b"data")
            # Manually mark completed
            state.completed = True

            with pytest.raises(AudioAssemblyError, match="Cannot append to completed assembly"):
                assembler.append_chunk(state, b"more data")
        finally:
            if os.path.exists(state.temp_file_path):
                os.unlink(state.temp_file_path)


class TestFinishAssembly:
    """Tests for finish_assembly: uploads to MinIO and publishes events."""

    def test_successful_upload_returns_result(self, assembler, mock_minio):
        """finish_assembly uploads to MinIO and returns AudioAssemblyResult."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio data here")

        result = assembler.finish_assembly(state)

        assert isinstance(result, AudioAssemblyResult)
        assert result.session_id == "sess-1"
        assert result.question_id == "q-1"
        assert result.minio_path == "s3://interview-platform/users/user-1/audio/sess-1/q-1.wav"
        assert result.file_size_bytes == 58  # 44-byte WAV header + 14 PCM bytes
        assert result.duration_ms >= 0
        assert result.kafka_published is True

    def test_calls_minio_put_object(self, assembler, mock_minio):
        """finish_assembly calls minio.put_object with correct parameters."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"chunk data")

        assembler.finish_assembly(state)

        mock_minio.put_object.assert_called_once()
        call_kwargs = mock_minio.put_object.call_args
        assert call_kwargs[1]["bucket_name"] == "interview-platform"
        assert call_kwargs[1]["object_name"] == "users/user-1/audio/sess-1/q-1.wav"
        assert call_kwargs[1]["length"] == 54
        assert call_kwargs[1]["content_type"] == "audio/wav"

    def test_marks_state_completed(self, assembler, mock_minio):
        """finish_assembly marks state.completed = True and sets minio_path."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"data")

        assembler.finish_assembly(state)

        assert state.completed is True
        assert state.minio_path == "s3://interview-platform/users/user-1/audio/sess-1/q-1.wav"

    def test_publishes_audio_assembled_event(self, assembler, mock_minio, mock_kafka_producer):
        """finish_assembly publishes audio.assembled event to Kafka."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio bytes")

        assembler.finish_assembly(state)

        mock_kafka_producer.publish.assert_called_once()
        call_kwargs = mock_kafka_producer.publish.call_args[1]
        assert call_kwargs["topic"] == AUDIO_ASSEMBLED_TOPIC
        assert call_kwargs["key"] == "sess-1"

        payload = call_kwargs["payload"]
        assert payload["event_type"] == "audio.assembled"
        assert payload["session_id"] == "sess-1"
        assert payload["question_id"] == "q-1"
        assert payload["user_id"] == "user-1"
        assert payload["minio_path"] == "s3://interview-platform/users/user-1/audio/sess-1/q-1.wav"
        assert payload["file_size_bytes"] == 54

    def test_uploads_a_decodable_wav(self, assembler, mock_minio):
        """Stored audio has the RIFF header implied by its audio/wav type."""
        captured: dict[str, bytes] = {}

        def capture_upload(**kwargs):
            captured["data"] = kwargs["data"].read()

        mock_minio.put_object.side_effect = capture_upload
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"\x01\x00" * 3)

        result = assembler.finish_assembly(state)

        assert captured["data"][:4] == b"RIFF"
        assert captured["data"][8:12] == b"WAVE"
        assert result.file_size_bytes == len(captured["data"]) == 50

    def test_cleans_up_temp_file(self, assembler, mock_minio):
        """finish_assembly removes the temp file after successful upload."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"data")
        temp_path = state.temp_file_path

        assembler.finish_assembly(state)

        assert not os.path.exists(temp_path)

    def test_raises_if_already_completed(self, assembler, mock_minio):
        """finish_assembly raises if state is already completed."""
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"data")
        assembler.finish_assembly(state)

        with pytest.raises(AudioAssemblyError, match="Assembly already completed"):
            assembler.finish_assembly(state)


class TestMinioUploadRetry:
    """Tests for MinIO upload retry logic (3x on failure)."""

    @patch("audio.assembler.time.sleep")
    def test_retries_on_first_failure(self, mock_sleep, assembler, mock_minio, mock_kafka_producer):
        """Retries upload if first attempt fails, succeeds on second."""
        mock_minio.put_object.side_effect = [
            Exception("Network error"),
            None,  # Success on 2nd attempt
        ]

        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio")

        result = assembler.finish_assembly(state)

        assert result.minio_path == "s3://interview-platform/users/user-1/audio/sess-1/q-1.wav"
        assert mock_minio.put_object.call_count == 2
        mock_sleep.assert_called_once_with(1.0)  # First retry delay

    @patch("audio.assembler.time.sleep")
    def test_retries_three_times_then_fails(self, mock_sleep, assembler, mock_minio, mock_kafka_producer):
        """After 3 failed attempts, raises AudioAssemblyError."""
        mock_minio.put_object.side_effect = Exception("Persistent failure")

        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio")

        with pytest.raises(AudioAssemblyError, match="MinIO upload failed after 3 attempts"):
            assembler.finish_assembly(state)

        assert mock_minio.put_object.call_count == MAX_UPLOAD_RETRIES

    @patch("audio.assembler.time.sleep")
    def test_exponential_backoff_delays(self, mock_sleep, assembler, mock_minio, mock_kafka_producer):
        """Retry delays use exponential backoff: 1s, 2s."""
        mock_minio.put_object.side_effect = Exception("Failure")

        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio")

        with pytest.raises(AudioAssemblyError):
            assembler.finish_assembly(state)

        # 3 attempts: sleep between 1st-2nd (1s) and between 2nd-3rd (2s)
        assert mock_sleep.call_count == 2
        mock_sleep.assert_any_call(1.0)
        mock_sleep.assert_any_call(2.0)

    @patch("audio.assembler.time.sleep")
    def test_publishes_failure_event_on_permanent_failure(
        self, mock_sleep, assembler, mock_minio, mock_kafka_producer
    ):
        """Publishes audio_assembly_failed event on permanent upload failure."""
        mock_minio.put_object.side_effect = Exception("Storage unavailable")

        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio data")

        with pytest.raises(AudioAssemblyError):
            assembler.finish_assembly(state)

        # Should have published the failure event
        mock_kafka_producer.publish.assert_called_once()
        call_kwargs = mock_kafka_producer.publish.call_args[1]
        assert call_kwargs["topic"] == AUDIO_ASSEMBLY_FAILED_TOPIC
        assert call_kwargs["key"] == "sess-1"

        payload = call_kwargs["payload"]
        assert payload["event_type"] == "audio_assembly_failed"
        assert payload["session_id"] == "sess-1"
        assert payload["question_id"] == "q-1"
        assert "Storage unavailable" in payload["error"]

    @patch("audio.assembler.time.sleep")
    def test_cleans_up_temp_file_on_failure(self, mock_sleep, assembler, mock_minio):
        """Temp file is cleaned up even when upload fails permanently."""
        mock_minio.put_object.side_effect = Exception("Failure")

        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"data")
        temp_path = state.temp_file_path

        with pytest.raises(AudioAssemblyError):
            assembler.finish_assembly(state)

        assert not os.path.exists(temp_path)

    @patch("audio.assembler.time.sleep")
    def test_success_on_third_attempt(self, mock_sleep, assembler, mock_minio, mock_kafka_producer):
        """Upload succeeds on the third (last) attempt."""
        mock_minio.put_object.side_effect = [
            Exception("Fail 1"),
            Exception("Fail 2"),
            None,  # Success on 3rd
        ]

        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio")

        result = assembler.finish_assembly(state)

        assert result.minio_path == "s3://interview-platform/users/user-1/audio/sess-1/q-1.wav"
        assert mock_minio.put_object.call_count == 3
        # Success event should be published
        mock_kafka_producer.publish.assert_called_once()
        call_kwargs = mock_kafka_producer.publish.call_args[1]
        assert call_kwargs["topic"] == AUDIO_ASSEMBLED_TOPIC


class TestMinioPathGeneration:
    """Tests for the MinIO path pattern."""

    def test_path_format(self, assembler, mock_minio):
        """MinIO path follows the pattern: s3://bucket/users/{userId}/audio/{sessionId}/{questionId}.wav"""
        state = assembler.begin_assembly("session-abc", "question-42", "user-xyz")
        assembler.append_chunk(state, b"data")

        result = assembler.finish_assembly(state)

        assert result.minio_path == (
            "s3://interview-platform/users/user-xyz/audio/session-abc/question-42.wav"
        )

    def test_path_with_special_characters(self, assembler, mock_minio):
        """Path handles IDs with UUIDs correctly."""
        state = assembler.begin_assembly(
            "550e8400-e29b-41d4-a716-446655440000",
            "q-123-abc",
            "user-deadbeef",
        )
        assembler.append_chunk(state, b"data")

        result = assembler.finish_assembly(state)

        expected = (
            "s3://interview-platform/users/user-deadbeef/audio/"
            "550e8400-e29b-41d4-a716-446655440000/q-123-abc.wav"
        )
        assert result.minio_path == expected


class TestNoKafkaProducer:
    """Tests for when Kafka producer is not configured (graceful degradation)."""

    def test_finish_assembly_works_without_kafka(self, mock_minio):
        """finish_assembly succeeds even without a Kafka producer."""
        assembler = AudioAssemblerService(
            minio_client=mock_minio,
            kafka_producer=None,
            bucket_name="interview-platform",
        )
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio data")

        result = assembler.finish_assembly(state)

        assert result.minio_path == "s3://interview-platform/users/user-1/audio/sess-1/q-1.wav"

    @patch("audio.assembler.time.sleep")
    def test_failure_without_kafka_still_raises(self, mock_sleep, mock_minio):
        """Permanent failure still raises even without Kafka producer."""
        mock_minio.put_object.side_effect = Exception("Failure")
        assembler = AudioAssemblerService(
            minio_client=mock_minio,
            kafka_producer=None,
            bucket_name="interview-platform",
        )
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"data")

        with pytest.raises(AudioAssemblyError):
            assembler.finish_assembly(state)


class TestKafkaPublishError:
    """Tests for handling Kafka publish errors gracefully."""

    def test_kafka_publish_error_does_not_break_result(self, assembler, mock_minio, mock_kafka_producer):
        """If Kafka publish fails, the result is still returned (logs error)."""
        mock_kafka_producer.publish.side_effect = Exception("Kafka unavailable")

        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio data")

        # Should not raise - Kafka failure is logged but not fatal
        result = assembler.finish_assembly(state)
        assert result.minio_path == "s3://interview-platform/users/user-1/audio/sess-1/q-1.wav"
        assert result.kafka_published is False


class TestBackgroundOfflineStt:
    """Offline STT runs after finish_assembly returns (off the StreamAudio thread)."""

    @pytest.fixture(autouse=True)
    def _enable_offline_stt(self, monkeypatch):
        monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "1")

    def test_returns_before_offline_stt_and_publishes_transcript_later(
        self, monkeypatch, assembler, mock_kafka_producer
    ):
        import threading

        started = threading.Event()
        release = threading.Event()
        seen_paths: list[str] = []

        def slow_transcribe(path, *, language=None, hotwords=None):
            seen_paths.append(str(path))
            # The WAV must still exist while the background job uses it.
            assert os.path.exists(path)
            started.set()
            assert release.wait(5.0)
            return "offline answer text"

        monkeypatch.setattr(
            "audit.rich_media.offline_answer_stt.transcribe_answer_offline",
            slow_transcribe,
        )
        state = assembler.begin_assembly("sess-1", "q-1", "user-1", language="vi")
        assembler.append_chunk(state, b"\x01\x00" * 1600)
        temp_path = state.temp_file_path

        result = assembler.finish_assembly(state)

        # Upload done and result returned while offline STT is still running.
        assert result.minio_path.endswith("/q-1.wav")
        assert result.publish_future is not None
        assert started.wait(5.0)
        assert not result.publish_future.done()
        mock_kafka_producer.publish.assert_not_called()
        assert os.path.exists(temp_path)

        release.set()
        assert result.publish_future.result(timeout=5.0) is True

        mock_kafka_producer.publish.assert_called_once()
        payload = mock_kafka_producer.publish.call_args[1]["payload"]
        assert payload["offline_transcript"] == "offline answer text"
        assert payload["minio_path"] == result.minio_path
        assert result.kafka_published is True
        # Background job owned and removed the temp files.
        assert not os.path.exists(temp_path)
        assert not any(os.path.exists(p) for p in seen_paths)
        assembler.shutdown()

    def test_queue_full_publishes_immediately_without_transcript(
        self, monkeypatch, assembler, mock_kafka_producer
    ):
        import audio.assembler as assembler_module

        monkeypatch.setattr(
            "audit.rich_media.offline_answer_stt.transcribe_answer_offline",
            lambda *_a, **_k: "never",
        )
        # Exhaust the bounded queue.
        slots = assembler._offline_slots
        taken = 0
        while slots.acquire(blocking=False):
            taken += 1
        try:
            state = assembler.begin_assembly("sess-1", "q-1", "user-1")
            assembler.append_chunk(state, b"audio data")
            temp_path = state.temp_file_path

            result = assembler.finish_assembly(state)
        finally:
            for _ in range(taken):
                slots.release()

        assert result.publish_future is None
        assert result.kafka_published is True
        payload = mock_kafka_producer.publish.call_args[1]["payload"]
        assert "offline_transcript" not in payload
        assert not os.path.exists(temp_path)
        assert assembler_module.OFFLINE_STT_QUEUE_MAX >= 1

    def test_offline_failure_still_publishes_event(
        self, monkeypatch, assembler, mock_kafka_producer
    ):
        def boom(*_a, **_k):
            raise RuntimeError("whisper missing")

        monkeypatch.setattr(
            "audit.rich_media.offline_answer_stt.transcribe_answer_offline", boom
        )
        state = assembler.begin_assembly("sess-1", "q-1", "user-1")
        assembler.append_chunk(state, b"audio data")

        result = assembler.finish_assembly(state)

        assert result.publish_future.result(timeout=5.0) is True
        mock_kafka_producer.publish.assert_called_once()
        assembler.shutdown()


class TestNudgeGateWithBackgroundPublish:
    """The scripted-reading nudge is disarmed if the deferred publish fails."""

    def test_failed_background_publish_clears_nudge(self):
        from concurrent.futures import Future

        from audio.recording.stream import _disarm_nudge_on_publish_failure

        calls: list[tuple[str, bool]] = []
        future: Future = Future()
        _disarm_nudge_on_publish_failure(
            future,
            session_id="sess-1",
            question_id="q-1",
            set_last_turn_scripted=lambda sid, flag: calls.append((sid, flag)),
        )
        future.set_result(False)
        assert calls == [("sess-1", False)]

    def test_successful_background_publish_keeps_nudge(self):
        from concurrent.futures import Future

        from audio.recording.stream import _disarm_nudge_on_publish_failure

        calls: list[tuple[str, bool]] = []
        future: Future = Future()
        _disarm_nudge_on_publish_failure(
            future,
            session_id="sess-1",
            question_id="q-1",
            set_last_turn_scripted=lambda sid, flag: calls.append((sid, flag)),
        )
        future.set_result(True)
        assert calls == []
