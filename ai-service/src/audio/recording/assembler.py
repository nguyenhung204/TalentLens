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
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from minio import Minio

logger = logging.getLogger(__name__)

# MinIO upload retry configuration
MAX_UPLOAD_RETRIES = 3
RETRY_BASE_DELAY_SECONDS = 1.0

# Kafka topics
AUDIO_ASSEMBLED_TOPIC = "audio.assembled"
AUDIO_ASSEMBLY_FAILED_TOPIC = "audio_assembly_failed"

# Background offline STT: one CPU worker; pending jobs beyond the bound are
# skipped (event published without transcript) instead of piling up.
OFFLINE_STT_QUEUE_MAX = int(os.environ.get("ASSEMBLE_OFFLINE_STT_QUEUE_MAX", "16"))


def _offline_stt_enabled() -> bool:
    return os.environ.get("ASSEMBLE_OFFLINE_STT", "true").strip().lower() in (
        "1",
        "true",
        "yes",
    )


# MinIO bucket and path pattern
DEFAULT_BUCKET = "interview-platform"
AUDIO_PATH_TEMPLATE = "users/{user_id}/audio/{session_id}/{question_id}.wav"
AUDIO_TURN_PATH_TEMPLATE = "users/{user_id}/audio/{session_id}/{question_id}/{turn_id}.wav"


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
    turn_id: str = ""
    temp_file_path: str = ""
    total_bytes_written: int = 0
    chunk_count: int = 0
    started_at: float = 0.0
    completed: bool = False
    minio_path: str | None = None
    cadence: dict[str, Any] | None = None
    language: str | None = None
    # Fraction of rail-pinned (clipped) samples in the assembled answer, if measured.
    clip_ratio: float | None = None
    # True when clip_ratio crossed the flag threshold (STT is low-confidence).
    clipped: bool = False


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
            While ``publish_future`` is pending this is provisional (False).
        offline_transcript: Best-effort full-utterance offline STT for report write-back.
            Filled in by the background job (not available on return).
        publish_future: Set when offline STT + the audio.assembled publish were
            handed to the background executor; resolves to ``kafka_published``.
    """

    session_id: str
    question_id: str
    minio_path: str
    duration_ms: int
    file_size_bytes: int
    kafka_published: bool = False
    offline_transcript: str | None = None
    publish_future: Future | None = None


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

        # Browser chunks are raw PCM16, not a WAV file. Wrap them before
        # storage so every object advertised as audio/wav is decodable later.
        upload_path = f"{state.temp_file_path}.upload.wav"
        try:
            from audio.clip_guard import read_pcm16, write_wav16k_mono

            write_wav16k_mono(Path(upload_path), read_pcm16(Path(state.temp_file_path)))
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
            "turn_id": state.turn_id,
            "user_id": state.user_id,
            "minio_path": result.minio_path,
            "duration_ms": result.duration_ms,
            "file_size_bytes": result.file_size_bytes,
        }
        if state.cadence:
            payload["cadence"] = state.cadence
        if result.offline_transcript:
            payload["offline_transcript"] = result.offline_transcript
        if state.language:
            payload["language"] = state.language
        if state.clip_ratio is not None:
            payload["clip_ratio"] = state.clip_ratio
            payload["clipped"] = state.clipped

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

    def _offline_transcribe_best_effort(
        self,
        state: AudioAssemblyState,
        source_path: str | None = None,
    ) -> str | None:
        """Re-transcribe assembled WAV for report write-back (best-effort).

        The assembled temp file is headerless raw PCM16; we first run it through
        the clip guard, which measures clipping, softly reconstructs clipped runs,
        normalizes headroom, and writes a proper RIFF WAV that the offline ffmpeg
        path can read. Disabled when ``ASSEMBLE_OFFLINE_STT=0``. Never raises —
        live assembly must not fail because offline STT is unavailable.
        """
        if not _offline_stt_enabled():
            return None
        path = source_path or state.temp_file_path
        if not path or not os.path.exists(path):
            return None

        prepared_path = f"{path}.stt.wav"
        transcribe_path = path
        try:
            from audio.clip_guard import prepare_for_offline

            stats = prepare_for_offline(Path(path), Path(prepared_path))
            state.clip_ratio = round(stats.clip_fraction, 4)
            # Only true hard-clipping marks the answer low-confidence. A merely
            # hot/loud mic that still transcribes fine is logged for diagnostics
            # but must not degrade the report or nag the candidate.
            state.clipped = stats.clipped
            transcribe_path = prepared_path
            if stats.clipped:
                logger.warning(
                    "Clipping detected session=%s question=%s clip_ratio=%.3f "
                    "peak_dbfs=%.1f rms_dbfs=%.1f — audio was hot; STT low-confidence",
                    state.session_id,
                    state.question_id,
                    stats.clip_fraction,
                    stats.peak_dbfs,
                    stats.rms_dbfs,
                )
            elif stats.hot:
                logger.info(
                    "Hot mic (diagnostic) session=%s question=%s rms_dbfs=%.1f "
                    "peak_dbfs=%.1f — loud input, not flagged low-confidence",
                    state.session_id,
                    state.question_id,
                    stats.rms_dbfs,
                    stats.peak_dbfs,
                )
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Clip guard skipped session=%s question=%s: %s",
                state.session_id,
                state.question_id,
                exc,
            )
            transcribe_path = path

        try:
            from audit.rich_media.chapters import transcribe_answer_text_offline

            text = transcribe_answer_text_offline(
                Path(transcribe_path),
                language=state.language,
            )
            text = (text or "").strip()
            if text:
                logger.info(
                    "Offline assemble transcript session=%s question=%s chars=%d",
                    state.session_id,
                    state.question_id,
                    len(text),
                )
            return text or None
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Offline assemble STT skipped session=%s question=%s: %s",
                state.session_id,
                state.question_id,
                exc,
            )
            return None
        finally:
            self._cleanup_temp_file(prepared_path)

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
