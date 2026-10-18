"""Recorded-answer chunk assembly and MinIO upload.

Accumulates audio chunks received from the gRPC audio stream to a local
temporary file, then uploads the complete recording to MinIO when the stream
ends. Publishes an 'audio.assembled' Kafka event on success, or an
'audio_assembly_failed' event on permanent failure (after 3 retry attempts).

The best-effort offline re-transcription (CPU Whisper, beam=5, often tens of
seconds) runs on a bounded single-worker background executor, so the StreamAudio
thread returns as soon as the upload is done. The background job owns the temp
files, attaches the offline transcript + clip stats to 'audio.assembled' (the
gateway's report write-back reads it there) and publishes it. When the queue is
full or offline STT is disabled the event is published immediately without a
transcript — the rich-media worker re-transcribes later anyway.

The service is registered in ServiceRegistry as 'audio_assembler_service'.

Requirements validated: 5.2, 15.3
"""

from __future__ import annotations

import logging
import os
import tempfile
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Any

from minio import Minio

from .events import (
    AUDIO_ASSEMBLED_TOPIC,  # noqa: F401 — re-exported (audio.assembler API)
    AUDIO_ASSEMBLY_FAILED_TOPIC,  # noqa: F401 — re-exported
    publish_assembled_event,
    publish_failure_event,
)
from .models import (
    MAX_ASSEMBLY_BYTES,
    AudioAssemblyError,
    AudioAssemblyLimitExceeded,
    AudioAssemblyResult,
    AudioAssemblyState,
)
from .wav_prepare import note_chunk_offset, write_answer_wav
from .offline_transcribe import (
    offline_stt_enabled as _offline_stt_enabled,
    offline_transcribe_best_effort,
    remove_file_quietly,
)

logger = logging.getLogger(__name__)

# MinIO upload retry configuration
MAX_UPLOAD_RETRIES = 3
RETRY_BASE_DELAY_SECONDS = 1.0

# Background offline STT: one CPU worker; pending jobs beyond the bound are
# skipped (event published without transcript) instead of piling up.
OFFLINE_STT_QUEUE_MAX = int(os.environ.get("ASSEMBLE_OFFLINE_STT_QUEUE_MAX", "16"))


# MinIO bucket and path pattern
DEFAULT_BUCKET = "interview-platform"
AUDIO_PATH_TEMPLATE = "users/{user_id}/audio/{session_id}/{question_id}.wav"
AUDIO_TURN_PATH_TEMPLATE = "users/{user_id}/audio/{session_id}/{question_id}/{turn_id}.wav"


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
        self._offline_executor: ThreadPoolExecutor | None = None
        self._offline_slots = threading.BoundedSemaphore(max(1, OFFLINE_STT_QUEUE_MAX))
        self._offline_lock = threading.Lock()
        self._shutting_down = False

    def begin_assembly(
        self,
        session_id: str,
        question_id: str,
        user_id: str,
        turn_id: str = "",
        language: str | None = None,
    ) -> AudioAssemblyState:
        """Begin a new audio assembly session by creating a temp file.

        Args:
            session_id: The interview session identifier.
            question_id: The question identifier being answered.
            user_id: The user recording the audio.
            language: Optional session language hint for offline re-transcribe.

        Returns:
            AudioAssemblyState tracking the assembly progress.
        """
        # Create a temporary file for accumulating chunks
        temp_fd, temp_path = tempfile.mkstemp(suffix=".wav", prefix=f"audio_{session_id}_")
        os.close(temp_fd)  # Close the file descriptor; we'll write via open()

        state = AudioAssemblyState(
            session_id=session_id,
            question_id=question_id,
            turn_id=turn_id,
            user_id=user_id,
            temp_file_path=temp_path,
            started_at=time.time(),
            language=(language or "").strip().lower()[:2] or None,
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
        if state.total_bytes_written + len(chunk_data) > MAX_ASSEMBLY_BYTES:
            raise AudioAssemblyLimitExceeded(
                f"Answer recording longer than {MAX_ASSEMBLY_BYTES} bytes: "
                f"session={state.session_id}, question={state.question_id}"
            )

        note_chunk_offset(state, state.total_bytes_written, chunk_data)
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

    def discard_assembly(self, state: AudioAssemblyState) -> None:
        """Abandon an assembly that will never be finished: drop its temp file.

        Used for ghost (too short), duplicate, oversized, cancelled or failed
        streams. Idempotent; a completed assembly's files belong to the
        upload / offline-STT path and are left alone.
        """
        if state.completed:
            return
        state.completed = True
        if state.temp_file_path:
            self._cleanup_temp_file(state.temp_file_path)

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
        path_template = AUDIO_TURN_PATH_TEMPLATE if state.turn_id else AUDIO_PATH_TEMPLATE
        path_values = {
            "user_id": state.user_id,
            "session_id": state.session_id,
            "question_id": state.question_id,
        }
        if state.turn_id:
            path_values["turn_id"] = state.turn_id
        object_key = path_template.format(**path_values)
        minio_path = f"s3://{self._bucket_name}/{object_key}"

        # Declared PCM is written as-is; WebM/Ogg (declared or detected) is
        # decoded to PCM16 16 kHz first, so every object advertised as
        # audio/wav really is speech, not container bytes behind a RIFF header.
        upload_path = f"{state.temp_file_path}.upload.wav"
        try:
            write_answer_wav(state, Path(upload_path))
            file_size = os.path.getsize(upload_path)
        except (OSError, ValueError) as e:
            self._publish_failure_event(state, str(e))
            self._cleanup_temp_file(upload_path)
            self._cleanup_temp_file(state.temp_file_path)
            raise AudioAssemblyError(
                f"Cannot prepare WAV upload: {e}"
            ) from e

        # Upload to MinIO with retry
        upload_error: Exception | None = None
        for attempt in range(1, MAX_UPLOAD_RETRIES + 1):
            try:
                self._upload_to_minio(upload_path, object_key)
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
            self._cleanup_temp_file(upload_path)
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

        # Offline STT off the live path: the background job now owns both temp
        # files and publishes audio.assembled (with transcript) when done.
        if _offline_stt_enabled():
            future = self._submit_offline_job(state, result, upload_path)
            if future is not None:
                result.publish_future = future
                logger.info(
                    f"Audio assembly uploaded: session={state.session_id}, "
                    f"question={state.question_id}, minio_path={minio_path}, "
                    f"size={file_size} bytes, duration={duration_ms}ms, "
                    f"offline_stt=queued"
                )
                return result

        # Publish success event — verbal nudge gate depends on this succeeding.
        result.kafka_published = self._publish_assembled_event(state, result)

        # Clean up temp file
        self._cleanup_temp_file(upload_path)
        self._cleanup_temp_file(state.temp_file_path)

        logger.info(
            f"Audio assembly complete: session={state.session_id}, "
            f"question={state.question_id}, minio_path={minio_path}, "
            f"size={file_size} bytes, duration={duration_ms}ms, "
            f"kafka_published={result.kafka_published}"
        )

        return result

    def _submit_offline_job(
        self,
        state: AudioAssemblyState,
        result: AudioAssemblyResult,
        upload_path: str,
    ) -> Future | None:
        """Queue offline STT + publish; None when the bounded queue is full."""
        if self._shutting_down or not self._offline_slots.acquire(blocking=False):
            logger.warning(
                "Offline assemble STT skipped (queue full or shutting down, max=%d) "
                "session=%s question=%s — rich-media worker will re-transcribe",
                OFFLINE_STT_QUEUE_MAX,
                state.session_id,
                state.question_id,
            )
            return None
        try:
            with self._offline_lock:
                if self._offline_executor is None:
                    self._offline_executor = ThreadPoolExecutor(
                        max_workers=1,
                        thread_name_prefix="assemble-offline-stt",
                    )
                future = self._offline_executor.submit(
                    self._run_offline_job, state, result, upload_path
                )
        except Exception as exc:  # noqa: BLE001 — e.g. executor already shut down
            self._offline_slots.release()
            logger.warning("Offline assemble STT not queued: %s", exc)
            return None
        future.add_done_callback(lambda _f: self._offline_slots.release())
        return future

    def _run_offline_job(
        self,
        state: AudioAssemblyState,
        result: AudioAssemblyResult,
        upload_path: str,
    ) -> bool:
        """Background: offline STT → publish audio.assembled → remove temp files.

        Never raises; the event is always published (with or without the
        transcript) so the gateway still attaches the answer audio.
        """
        try:
            if not self._shutting_down:
                result.offline_transcript = self._offline_transcribe_best_effort(
                    state, upload_path
                )
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Offline assemble STT failed session=%s question=%s: %s",
                state.session_id,
                state.question_id,
                exc,
            )
        try:
            result.kafka_published = self._publish_assembled_event(state, result)
        finally:
            self._cleanup_temp_file(upload_path)
            self._cleanup_temp_file(state.temp_file_path)
        logger.info(
            "Audio assembly complete (offline STT done): session=%s question=%s "
            "transcript_chars=%d kafka_published=%s",
            state.session_id,
            state.question_id,
            len(result.offline_transcript or ""),
            result.kafka_published,
        )
        return result.kafka_published

    def shutdown(self) -> None:
        """Drain queued jobs: remaining ones skip STT but still publish."""
        self._shutting_down = True
        with self._offline_lock:
            executor, self._offline_executor = self._offline_executor, None
        if executor is not None:
            executor.shutdown(wait=True)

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
        """Publish audio.assembled (True when published or no producer)."""
        return publish_assembled_event(self._kafka_producer, state, result)

    def _offline_transcribe_best_effort(
        self,
        state: AudioAssemblyState,
        source_path: str | None = None,
    ) -> str | None:
        """Re-transcribe the assembled WAV for report write-back (never raises)."""
        return offline_transcribe_best_effort(state, source_path)

    def _publish_failure_event(
        self,
        state: AudioAssemblyState,
        error_message: str,
    ) -> None:
        """Publish audio_assembly_failed (best effort)."""
        publish_failure_event(self._kafka_producer, state, error_message)

    @staticmethod
    def _cleanup_temp_file(file_path: str) -> None:
        """Remove the temporary file, ignoring errors if it doesn't exist."""
        remove_file_quietly(file_path)
