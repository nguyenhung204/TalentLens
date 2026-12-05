"""Streaming Whisper transcription engine (utterance-based)."""

from __future__ import annotations

import copy
import logging
import threading
from typing import Any

from ..config import (
    SUPPORTED_LANGUAGES,
    StreamConfig,
    build_initial_prompt,
    normalize_hotwords,
)
from ..decoder import IncrementalContainerDecoder
from ..device import resolve_device_and_compute_type
from ..energy import SpeechEnergyAnalyzer
from ..format import detect_audio_format
from ..types import TranscriptionEngine, TranscriptionSegment
from ..vad.silero import SileroVadOnnx, vad_from_config
from .model_loader import WhisperModelLoader
from .partial_budget import get_partial_budget, next_stream_key
from .stt_confidence import SttConfidenceMixin
from .whisper_decode import WhisperDecodeMixin
from .whisper_segmenter import UtteranceSegmenterMixin

logger = logging.getLogger(__name__)


class WhisperTranscriptionEngine(
    UtteranceSegmenterMixin,
    WhisperDecodeMixin,
    SttConfidenceMixin,
    TranscriptionEngine,
):
    """Streaming transcription backed by whisper.cpp (pywhispercpp).

    Accepts raw PCM or browser MediaRecorder WebM/Ogg. Segmentation is
    utterance-based: partials on a cadence (GPU), commit on trailing silence.
    Decode-time VAD uses Silero ONNX; Dual-Timer RMS remains the turn-taking brain.

    Segmentation lives in :class:`UtteranceSegmenterMixin` (whisper_segmenter.py),
    decode in :class:`WhisperDecodeMixin` (whisper_decode.py); this class owns
    stream state, model loading, container ingest and finalize.
    """

    def __init__(
        self,
        model_name: str = "large-v3-turbo-q5_0",
        device: str | None = None,
        compute_type: str | None = None,
        config: StreamConfig | None = None,
        loader: WhisperModelLoader | None = None,
    ) -> None:
        self._config = config or StreamConfig.from_db()
        self._energy = SpeechEnergyAnalyzer(self._config)
        resolved_device, resolved_compute = resolve_device_and_compute_type(
            device=device,
            compute_type=compute_type,
        )
        self._loader = loader or WhisperModelLoader(
            model_name,
            resolved_device,
            resolved_compute,
            # Keep the explicitly selected live model on CPU when CUDA is
            # unavailable. A slower Turbo Q5 is preferable to silently
            # substituting base/small and emitting an unreliable transcript.
            allow_cpu_heavy=True,
        )
        # Mirrored for tests / stream copies that mutate these fields.
        self._model_name = self._loader.model_name
        self._device = self._loader.device
        self._compute_type = self._loader.compute_type
        self._model = self._loader.model
        self._loaded = self._loader.loaded

        self._audio_buffer = bytearray()
        self._sample_rate = self._config.sample_rate
        self._bytes_per_sample = self._config.bytes_per_sample
        self._format: str | None = None
        # Declared uplink container (x-audio-format); None = legacy sniffing.
        self._input_format: str | None = None
        self._pcm_carry = b""
        self._decoder: IncrementalContainerDecoder | None = None
        self._bytes_since_transcribe = 0
        # Sentinel: fire first partial as soon as min_transcribe_seconds is met,
        # not after partial_interval seconds of wall-clock from process start.
        self._last_transcribe_time = -1e9
        self._current_hypothesis = ""
        self._reset_partial_state()
        self._transcript_parts: list[str] = []
        self._language_hint: str | None = None
        self._locked_language: str | None = None
        # Stable for the stream lifetime — never rebuild per partial/final.
        self._hotwords: list[str] = []
        self._cached_initial_prompt: str | None = None
        self._pending_container_bytes = bytearray()
        self._load_lock = threading.Lock()
        # Identity in the process-wide partial budget (active-speaker registry).
        self._stream_key = next_stream_key()
        self._vad: SileroVadOnnx | None = (
            vad_from_config(self._config.vad_parameters)
            if self._config.vad_filter
            else None
        )
        # Last final-turn cadence summary (session integrity; not on gRPC wire).
        self.last_cadence_metrics: dict[str, Any] | None = None
        self._reset_confidence()
        self._last_timing_segments: list[dict[str, Any]] = []
        self._last_audio_duration_sec: float = 0.0

    def _adopt_shared_model(self) -> bool:
        """Reuse the model the shared loader already holds (no second load).

        Stream engines are shallow copies taken possibly *before* the parent's
        preload finished; they must pick up that one model instead of loading
        their own copy of the weights.
        """
        loader = self._loader
        if not getattr(loader, "loaded", False) or getattr(loader, "model", None) is None:
            return False
        self._model = loader.model
        self._loaded = True
        self._model_name = loader.model_name
        self._device = loader.device
        self._compute_type = loader.compute_type
        return True

    def _load_retry_allowed(self) -> bool:
        retry_allowed = getattr(self._loader, "retry_allowed", None)
        return bool(retry_allowed()) if callable(retry_allowed) else True

    def ensure_loaded(self, *, blocking: bool = True) -> None:
        """Load (or adopt) the shared model.

        ``blocking=False`` (audio hot path) returns immediately while another
        thread is loading or a failed load is in backoff; audio keeps
        buffering and is decoded once the model is ready. ``finalize`` blocks.
        """
        if self._loaded:
            return
        if self._adopt_shared_model() or not self._load_retry_allowed():
            return
        if not self._load_lock.acquire(blocking=blocking):
            return
        try:
            if self._loaded or self._adopt_shared_model():
                return
            if not self._load_retry_allowed():
                return
            success = False
            try:
                self._try_load_model()
                success = bool(self._loaded)
            finally:
                record_attempt = getattr(self._loader, "record_attempt", None)
                if callable(record_attempt):
                    record_attempt(success)
        finally:
            self._load_lock.release()

    def preload_async(self) -> None:
        thread = threading.Thread(
            target=self.ensure_loaded,
            name="whisper-preload",
            daemon=True,
        )
        thread.start()

    def set_language_hint(self, language: str | None) -> None:
        language = (language or "").strip().lower()
        self._language_hint = language if language in SUPPORTED_LANGUAGES else None
        # Gate 1: hard-lock decode language when force_language is on (default).
        # Recruiter session preference (vi/en) must never auto-detect to pt/is/zh.
        # With STT_FORCE_LANGUAGE=false the hint is only a prior; lock waits for
        # the first confident supported-language detection.
        if self._language_hint and self._config.force_language:
            self._locked_language = self._language_hint
        else:
            self._locked_language = None
        self._cached_initial_prompt = None

    def set_hotwords(self, hotwords: list[str] | None) -> None:
        """Set ≤5 JD hotwords once per stream (stable initial_prompt)."""
        self._hotwords = normalize_hotwords(hotwords)
        self._cached_initial_prompt = None

    def _initial_prompt(self, language: str | None) -> str:
        if self._cached_initial_prompt is None:
            prompt_lang = language if language in SUPPORTED_LANGUAGES else (
                self._language_hint or self._locked_language or "en"
            )
            self._cached_initial_prompt = build_initial_prompt(
                prompt_lang, self._hotwords
            )
        return self._cached_initial_prompt

    def create_stream_engine(self) -> WhisperTranscriptionEngine:
        engine = copy.copy(self)
        # Pick up Admin Settings for every new interview stream. The loaded
        # Whisper model remains shared, while in-flight streams keep their
        # original immutable config and are never altered mid-answer.
        engine._config = StreamConfig.from_db()
        engine._energy = SpeechEnergyAnalyzer(engine._config)
        engine._sample_rate = engine._config.sample_rate
        engine._bytes_per_sample = engine._config.bytes_per_sample
        engine._audio_buffer = bytearray()
        engine._format = None
        engine._input_format = None
        engine._pcm_carry = b""
        engine._decoder = None
        engine._bytes_since_transcribe = 0
        engine._last_transcribe_time = -1e9
        engine._current_hypothesis = ""
        engine._reset_partial_state()
        engine._transcript_parts = []
        engine._language_hint = None
        engine._locked_language = None
        engine._hotwords = list(self._hotwords)
        engine._cached_initial_prompt = None
        engine._pending_container_bytes = bytearray()
        engine._stream_key = next_stream_key()
        # Per-stream VAD state (LSTM/context); the Silero ORT session itself is
        # shared process-wide. Shared C-model + _infer_lock stay on parent copy.
        if self._config.vad_filter:
            engine._vad = vad_from_config(self._config.vad_parameters)
        else:
            engine._vad = None
        engine.last_cadence_metrics = None
        engine._reset_confidence()
        engine._last_timing_segments = []
        engine._last_audio_duration_sec = 0.0
        return engine

    def _try_load_model(self) -> None:
        """Load whisper.cpp via pywhispercpp (patched by unit tests)."""
        self._loader.model_name = self._model_name
        self._loader.device = self._device
        self._loader.compute_type = self._compute_type
        self._loader.load()
        self._model = self._loader.model
        self._loaded = self._loader.loaded
        self._model_name = self._loader.model_name
        self._device = self._loader.device
        self._compute_type = self._loader.compute_type

    def _instantiate_whisper(self, model_name: str) -> Any:
        """Construct whisper.cpp backend (used by unit tests)."""
        self._loader.device = self._device
        self._loader.compute_type = self._compute_type
        return self._loader.instantiate(model_name)

    def _flush_before_container_restart(self) -> list[TranscriptionSegment]:
        if self._decoder is not None:
            try:
                self._append_stream_pcm(self._decoder.poll(force=True))
            except Exception:  # noqa: BLE001
                pass
        if (
            self._loaded
            and self._model is not None
            and self._audio_buffer
            and self._energy.buffer_has_speech(bytes(self._audio_buffer))
        ):
            hypothesis = self._run_whisper(bytes(self._audio_buffer), is_final=True)
            if hypothesis:
                self._append_deduplicated(hypothesis)
        committed = " ".join(self._transcript_parts).strip()
        self._transcript_parts.clear()
        self._current_hypothesis = ""
        self._reset_partial_state()
        if not committed:
            return []
        return [
            TranscriptionSegment(
                text=committed,
                is_final=True,
                detected_language=self._locked_language
                or self._language_hint
                or "unknown",
            )
        ]

    def _restart_container_segment(self, container_format: str) -> None:
        if self._decoder is not None:
            try:
                self._decoder.close()
            except Exception:  # noqa: BLE001
                pass
            self._decoder = None
        self._audio_buffer.clear()
        self._bytes_since_transcribe = 0
        self._last_transcribe_time = -1e9
        self._current_hypothesis = ""
        self._reset_partial_state()
        self._format = container_format
        logger.info(
            "Transcription stream container restarted: format=%s",
            container_format,
        )

    def set_input_format(self, input_format: str | None) -> None:
        """Declare the uplink container: ``pcm`` skips all sniffing.

        ``webm`` keeps header detection (MediaRecorder restarts) but never
        falls back to treating container bytes as PCM.
        """
        fmt = (input_format or "").strip().lower() or None
        self._input_format = fmt if fmt in ("pcm", "webm") else None
        if self._input_format == "pcm":
            self._format = "pcm"
            self._pending_container_bytes.clear()

    def _feed_declared_pcm(self, audio_data: bytes) -> list[TranscriptionSegment]:
        """Explicit PCM16 LE mono uplink: buffer as-is (keep odd-byte carry)."""
        data = self._pcm_carry + audio_data
        usable = len(data) - (len(data) % self._bytes_per_sample)
        self._pcm_carry = data[usable:]
        if usable:
            self._append_stream_pcm(data[:usable])
            self._bytes_since_transcribe += usable
        if not self._loaded or self._model is None:
            return []
        return self._maybe_transcribe()

    def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
        self.ensure_loaded(blocking=False)
        if self._input_format == "pcm":
            self._format = "pcm"
            return self._feed_declared_pcm(audio_data or b"")
        flushed: list[TranscriptionSegment] = []
        if audio_data:
            detected = detect_audio_format(audio_data)
            if self._format is None:
                if detected in ("webm", "ogg"):
                    self._format = detected
                    # Drop any pre-header junk (never decode it as PCM).
                    self._pending_container_bytes.clear()
                    logger.info(
                        "Transcription stream format detected: %s", self._format
                    )
                elif detected == "pcm":
                    self._format = "pcm"
                    logger.info(
                        "Transcription stream format detected: %s", self._format
                    )
                else:
                    # Browser MediaRecorder: hold until EBML/Ogg header arrives.
                    # Never treat mid-stream fragments as int16 PCM.
                    self._pending_container_bytes.extend(audio_data)
                    if self._input_format == "webm":
                        # Declared container: never reinterpret it as PCM.
                        self._cap_pending_container_bytes()
                    elif len(self._pending_container_bytes) > 64_000:
                        logger.warning(
                            "No WebM/Ogg header after %d bytes; assuming raw pcm",
                            len(self._pending_container_bytes),
                        )
                        self._format = "pcm"
                        new_pcm = bytes(self._pending_container_bytes)
                        self._pending_container_bytes.clear()
                        self._append_stream_pcm(new_pcm)
                        self._bytes_since_transcribe += len(new_pcm)
                    return flushed + (
                        self._maybe_transcribe()
                        if self._loaded and self._model is not None
                        else []
                    )
            elif detected in ("webm", "ogg"):
                # New MediaRecorder segment (fresh EBML after TTS pause/resume).
                if self._format in ("pcm", "webm", "ogg"):
                    flushed = self._flush_before_container_restart()
                    self._restart_container_segment(detected)

            if self._format in ("webm", "ogg") and self._loaded:
                if self._decoder is None:
                    self._decoder = IncrementalContainerDecoder(
                        self._format,
                        self._sample_rate,
                    )
                    if self._pending_container_bytes:
                        self._decoder.feed(bytes(self._pending_container_bytes))
                        self._pending_container_bytes.clear()
                self._decoder.feed(audio_data)
                new_pcm = self._decoder.poll()
            elif self._format in ("webm", "ogg"):
                # Model not loaded yet — retain container bytes so finalize can
                # acknowledge that audio arrived (empty transcript, not silence).
                self._pending_container_bytes.extend(audio_data)
                new_pcm = b""
            elif self._format == "pcm":
                new_pcm = audio_data
            else:
                new_pcm = b""
            if new_pcm:
                self._append_stream_pcm(new_pcm)
                self._bytes_since_transcribe += len(new_pcm)
        if not self._loaded or self._model is None:
            return flushed
        return flushed + self._maybe_transcribe()

    def _cap_pending_container_bytes(self, limit: int = 1_000_000) -> None:
        overflow = len(self._pending_container_bytes) - limit
        if overflow > 0:
            logger.warning(
                "Declared webm uplink: %d bytes without a container header; "
                "dropping the oldest %d",
                len(self._pending_container_bytes),
                overflow,
            )
            del self._pending_container_bytes[:overflow]

    def finalize(self) -> list[TranscriptionSegment]:
        self.ensure_loaded()
        had_audio = (
            bool(self._audio_buffer)
            or self._decoder is not None
            or bool(self._pending_container_bytes)
        )
        if self._decoder is not None:
            self._append_stream_pcm(self._decoder.poll(force=True))
            self._decoder.close()
            self._decoder = None

        if not self._loaded or self._model is None:
            if had_audio:
                self._reset_stream_state()
                return [
                    TranscriptionSegment(
                        text="", is_final=True, detected_language="unknown"
                    )
                ]
            return []

        cfg = self._config
        max_final_bytes = int(cfg.finalize_max_seconds * cfg.bytes_per_second)
        if len(self._audio_buffer) > max_final_bytes:
            logger.warning(
                "Finalize: dropping %.1fs of backlog audio, transcribing last %.1fs",
                (len(self._audio_buffer) - max_final_bytes) / cfg.bytes_per_second,
                cfg.finalize_max_seconds,
            )
            del self._audio_buffer[:-max_final_bytes]
        if self._audio_buffer and self._energy.buffer_has_speech(
            bytes(self._audio_buffer)
        ):
            hypothesis = self._run_whisper(bytes(self._audio_buffer), is_final=True)
            if hypothesis:
                self._append_deduplicated(hypothesis)
        self._audio_buffer.clear()
        self._current_hypothesis = ""
        self._reset_partial_state()

        final_text = " ".join(self._transcript_parts).strip()
        # Prefer the locked (actually-decoded) language over the session prior.
        detected_language = (
            self._locked_language or self._language_hint or "unknown"
        )
        if not had_audio and not final_text:
            self._reset_stream_state()
            return []
        cadence = self._finalize_cadence_metrics()
        self._reset_stream_state()
        return [
            TranscriptionSegment(
                text=final_text,
                is_final=True,
                detected_language=detected_language,
                cadence=cadence,
            )
        ]

    def _reset_stream_state(self) -> None:
        if self._decoder is not None:
            self._decoder.close()
            self._decoder = None
        self._audio_buffer.clear()
        # A declared uplink format holds for the whole stream.
        self._format = "pcm" if self._input_format == "pcm" else None
        self._pcm_carry = b""
        self._bytes_since_transcribe = 0
        self._last_transcribe_time = -1e9
        self._current_hypothesis = ""
        self._reset_partial_state()
        self._transcript_parts.clear()
        self._pending_container_bytes.clear()
        self._language_hint = None
        self._locked_language = None
        # Keep hotwords across reset within the same stream engine copy;
        # create_stream_engine starts clean. Shared parent may retain catalog.
        self._cached_initial_prompt = None
        if self._vad is not None:
            self._vad.reset_state()
        get_partial_budget().release(self._stream_key)
        # Preserve last_cadence_metrics across reset so StreamAudio can read it
        # after process_stream; clear only the staging buffers.
        self._last_timing_segments = []
        self._last_audio_duration_sec = 0.0

    def reset(self) -> None:
        self._input_format = None
        self._reset_stream_state()
        self.last_cadence_metrics = None
        self._reset_confidence()
