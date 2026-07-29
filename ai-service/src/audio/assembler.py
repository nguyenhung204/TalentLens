"""AudioAssemblerService for audio file assembly and MinIO upload.

Accumulates audio chunks received from the gRPC audio stream to a local
temporary file, then uploads the complete recording to MinIO when the stream
ends. Publishes an 'audio.assembled' Kafka event on success, or an
'audio_assembly_failed' event on permanent failure (after 3 retry attempts).

The service is registered in ServiceRegistry as 'audio_assembler_service'.

Requirements validated: 5.2, 15.3
"""

from __future__ import annotations

import logging
import os
import tempfile
import time
from dataclasses import dataclass
from typing import Any

from minio import Minio
from minio.error import S3Error

logger = logging.getLogger(__name__)

# MinIO upload retry configuration
MAX_UPLOAD_RETRIES = 3
RETRY_BASE_DELAY_SECONDS = 1.0

# Kafka topics
AUDIO_ASSEMBLED_TOPIC = "audio.assembled"
AUDIO_ASSEMBLY_FAILED_TOPIC = "audio_assembly_failed"

# MinIO bucket and path pattern
DEFAULT_BUCKET = "interview-platform"
AUDIO_PATH_TEMPLATE = "users/{user_id}/audio/{session_id}/{question_id}.wav"


@dataclass
class AudioAssemblyState:
    """Tracks the state of audio chunk assembly for a single answer recording.

    Attributes:
        session_id: The interview session identifier.
        question_id: The question being answered.
        user_id: The user who is recording.
        temp_file_path: Local temp file accumulating chunks.
        total_bytes_written: Total bytes written to temp file.
        chunk_count: Number of chunks received.
        started_at: Timestamp when assembly started.
        completed: Whether assembly is finished.
        minio_path: Set after successful upload to MinIO.
        cadence: Optional speech-cadence integrity summary for this turn.
    """

    session_id: str
    question_id: str
    user_id: str
    temp_file_path: str = ""
    total_bytes_written: int = 0
    chunk_count: int = 0
    started_at: float = 0.0
    completed: bool = False
    minio_path: str | None = None
    cadence: dict[str, Any] | None = None


@dataclass
class AudioAssemblyResult:
    """Returned after audio assembly and MinIO upload completes.

    Attributes:
        session_id: The interview session identifier.
        question_id: The question that was answered.
        minio_path: The MinIO storage path (e.g., s3://bucket/users/{userId}/audio/{sessionId}/{questionId}.wav).
        duration_ms: Time taken for the assembly process in milliseconds.
        file_size_bytes: Size of the uploaded audio file in bytes.
        kafka_published: True when audio.assembled was published (or no producer).
    """

    session_id: str
    question_id: str
    minio_path: str
    duration_ms: int
    file_size_bytes: int
    kafka_published: bool = False


class AudioAssemblyError(Exception):
    """Raised when audio assembly fails permanently (after all retries)."""

    pass


class AudioAssemblerService:
    """Accumulates audio chunks to a temp file, uploads to MinIO, publishes events.

    Lifecycle:
    1. begin_assembly() - Creates a temp file and returns an AudioAssemblyState
    2. append_chunk() - Appends binary audio data to the temp file
    3. finish_assembly() - Uploads the completed file to MinIO and publishes event

    On MinIO upload failure, retries up to 3 times with exponential backoff.
    On permanent failure, publishes 'audio_assembly_failed' event.
    """

    def __init__(
        self,
        minio_client: Minio,
        kafka_producer: Any | None = None,
        bucket_name: str = DEFAULT_BUCKET,
    ) -> None:
        """Initialize the AudioAssemblerService.

        Args:
            minio_client: A configured Minio client for uploading files.
            kafka_producer: AIKafkaProducer instance for publishing events.
            bucket_name: The MinIO bucket name for audio storage.
        """
        self._minio_client = minio_client
        self._kafka_producer = kafka_producer
        self._bucket_name = bucket_name

    def begin_assembly(
        self,
        session_id: str,
        question_id: str,
        user_id: str,
    ) -> AudioAssemblyState:
        """Begin a new audio assembly session by creating a temp file.

        Args:
            session_id: The interview session identifier.
            question_id: The question identifier being answered.
            user_id: The user recording the audio.

        Returns:
            AudioAssemblyState tracking the assembly progress.
        """
        # Create a temporary file for accumulating chunks
        temp_fd, temp_path = tempfile.mkstemp(suffix=".wav", prefix=f"audio_{session_id}_")
        os.close(temp_fd)  # Close the file descriptor; we'll write via open()

        state = AudioAssemblyState(
            session_id=session_id,
            question_id=question_id,
            user_id=user_id,
            temp_file_path=temp_path,
            started_at=time.time(),
        )

        logger.info(
            f"Audio assembly started: session={session_id}, "
            f"question={question_id}, temp_file={temp_path}"
        )

        return state

    def append_chunk(self, state: AudioAssemblyState, chunk_data: bytes) -> AudioAssemblyState:
        """Append an audio chunk to the temp file.

        Args:
            state: The current AudioAssemblyState.
            chunk_data: Binary audio data to append.

        Returns:
            Updated AudioAssemblyState with incremented counters.

        Raises:
            AudioAssemblyError: If the assembly is already completed or write fails.
        """
        if state.completed:
            raise AudioAssemblyError(
                f"Cannot append to completed assembly: session={state.session_id}"
            )

        if not chunk_data:
            return state

        try:
            with open(state.temp_file_path, "ab") as f:
                f.write(chunk_data)
        except OSError as e:
            raise AudioAssemblyError(
                f"Failed to write chunk to temp file: {e}"
            ) from e

        state.total_bytes_written += len(chunk_data)
        state.chunk_count += 1

        return state

    def finish_assembly(self, state: AudioAssemblyState) -> AudioAssemblyResult:
        """Complete the assembly, upload to MinIO, and publish events.

        Uploads the assembled temp file to MinIO with retry logic (3 attempts).
        On success, publishes 'audio.assembled' event.
        On permanent failure, publishes 'audio_assembly_failed' event.

        Args:
            state: The AudioAssemblyState with the temp file to upload.

        Returns:
            AudioAssemblyResult with the MinIO path and metadata.

        Raises:
            AudioAssemblyError: If upload fails permanently after all retries.
        """
        if state.completed:
            raise AudioAssemblyError(
                f"Assembly already completed: session={state.session_id}"
            )

        # Build the MinIO object path
        object_key = AUDIO_PATH_TEMPLATE.format(
            user_id=state.user_id,
            session_id=state.session_id,
            question_id=state.question_id,
        )
        minio_path = f"s3://{self._bucket_name}/{object_key}"

        # Get file size
        try:
            file_size = os.path.getsize(state.temp_file_path)
        except OSError as e:
            self._publish_failure_event(state, str(e))
            raise AudioAssemblyError(
                f"Cannot read temp file size: {e}"
            ) from e

        # Upload to MinIO with retry
        upload_error: Exception | None = None
        for attempt in range(1, MAX_UPLOAD_RETRIES + 1):
            try:
                self._upload_to_minio(state.temp_file_path, object_key)
                upload_error = None
                break
            except Exception as e:
                upload_error = e
                logger.warning(
                    f"MinIO upload attempt {attempt}/{MAX_UPLOAD_RETRIES} failed: "
                    f"session={state.session_id}, error={e}"
                )
                if attempt < MAX_UPLOAD_RETRIES:
                    delay = RETRY_BASE_DELAY_SECONDS * (2 ** (attempt - 1))
                    time.sleep(delay)

        # Calculate duration
        duration_ms = int((time.time() - state.started_at) * 1000)

        if upload_error is not None:
            # Permanent failure after all retries
            error_msg = f"MinIO upload failed after {MAX_UPLOAD_RETRIES} attempts: {upload_error}"
            logger.error(
                f"Audio assembly failed permanently: session={state.session_id}, "
                f"question={state.question_id}, error={error_msg}"
            )
            self._publish_failure_event(state, error_msg)
            self._cleanup_temp_file(state.temp_file_path)
            raise AudioAssemblyError(error_msg)

        # Mark state as completed
        state.completed = True
        state.minio_path = minio_path

        # Build result
        result = AudioAssemblyResult(
            session_id=state.session_id,
            question_id=state.question_id,
            minio_path=minio_path,
            duration_ms=duration_ms,
            file_size_bytes=file_size,
            kafka_published=False,
        )

        # Publish success event — verbal nudge gate depends on this succeeding.
        result.kafka_published = self._publish_assembled_event(state, result)

        # Clean up temp file
        self._cleanup_temp_file(state.temp_file_path)

        logger.info(
            f"Audio assembly complete: session={state.session_id}, "
            f"question={state.question_id}, minio_path={minio_path}, "
            f"size={file_size} bytes, duration={duration_ms}ms, "
            f"kafka_published={result.kafka_published}"
        )

        return result

    def _upload_to_minio(self, file_path: str, object_key: str) -> None:
        """Upload a file to MinIO.

        Args:
            file_path: Local path of the file to upload.
            object_key: The object key in MinIO.

        Raises:
            S3Error: If the upload fails.
        """
        file_size = os.path.getsize(file_path)
        with open(file_path, "rb") as f:
            self._minio_client.put_object(
                bucket_name=self._bucket_name,
                object_name=object_key,
                data=f,
                length=file_size,
                content_type="audio/wav",
            )

    def _publish_assembled_event(
        self,
        state: AudioAssemblyState,
        result: AudioAssemblyResult,
    ) -> bool:
        """Publish audio.assembled event to Kafka.

        Returns:
            True if published successfully, or if no producer is configured
            (local/dev). False when a producer exists but publish fails.
        """
        if self._kafka_producer is None:
            logger.warning("No Kafka producer configured; skipping audio.assembled event")
            return True

        payload = {
            "event_type": "audio.assembled",
            "session_id": state.session_id,
            "question_id": state.question_id,
            "user_id": state.user_id,
            "minio_path": result.minio_path,
            "duration_ms": result.duration_ms,
            "file_size_bytes": result.file_size_bytes,
        }
        if state.cadence:
            payload["cadence"] = state.cadence

        try:
            self._kafka_producer.publish(
                topic=AUDIO_ASSEMBLED_TOPIC,
                payload=payload,
                key=state.session_id,
            )
            return True
        except Exception as e:
            logger.error(
                f"Failed to publish audio.assembled event: "
                f"session={state.session_id}, error={e}"
            )
            return False

    def _publish_failure_event(
        self,
        state: AudioAssemblyState,
        error_message: str,
    ) -> None:
        """Publish audio_assembly_failed event to Kafka.

        Args:
            state: The assembly state with session context.
            error_message: Description of the failure.
        """
        if self._kafka_producer is None:
            logger.warning("No Kafka producer configured; skipping audio_assembly_failed event")
            return

        payload = {
            "event_type": "audio_assembly_failed",
            "session_id": state.session_id,
            "question_id": state.question_id,
            "user_id": state.user_id,
            "error": error_message,
            "chunk_count": state.chunk_count,
            "total_bytes_written": state.total_bytes_written,
        }

        try:
            self._kafka_producer.publish(
                topic=AUDIO_ASSEMBLY_FAILED_TOPIC,
                payload=payload,
                key=state.session_id,
            )
        except Exception as e:
            logger.error(
                f"Failed to publish audio_assembly_failed event: "
                f"session={state.session_id}, error={e}"
            )

    @staticmethod
    def _cleanup_temp_file(file_path: str) -> None:
        """Remove the temporary file, ignoring errors if it doesn't exist.

        Args:
            file_path: Path to the temp file to remove.
        """
        try:
            os.unlink(file_path)
        except OSError:
            pass  # File may already be removed or inaccessible
