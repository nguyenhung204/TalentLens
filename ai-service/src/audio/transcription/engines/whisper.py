"""Streaming Whisper transcription engine (utterance-based)."""

from __future__ import annotations

import copy
import logging
import threading
import time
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
from ..cadence import analyze_speech_cadence
from ..hypothesis import (
    is_degenerate_hypothesis,
    is_latin_dominant_under_vi_lock,
    normalize_hypothesis,
    prefer_stable_partial,
)
from ..types import TranscriptionEngine, TranscriptionSegment
from ..vad.silero import SileroVadOnnx, vad_from_config
from ..whisper_policy import (
    apply_silero_speech_gate,
    beam_size_for_turn,
    below_min_transcribe,
    gate_noise_spike,
    gate_rms_floor,
    usable_pcm_bytes,
)
from .model_loader import WhisperModelLoader
from .partial_budget import get_partial_budget, next_stream_key, partial_audio_ctx
from .whisper_cpp import PRIORITY_FINAL, PRIORITY_PARTIAL, InferenceBusy

logger = logging.getLogger(__name__)


class WhisperTranscriptionEngine(TranscriptionEngine):
    """Streaming transcription backed by whisper.cpp (pywhispercpp).

    Accepts raw PCM or browser MediaRecorder WebM/Ogg. Segmentation is
    utterance-based: partials on a cadence (GPU), commit on trailing silence.
    Decode-time VAD uses Silero ONNX; Dual-Timer RMS remains the turn-taking brain.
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
        self._decoder: IncrementalContainerDecoder | None = None
        self._bytes_since_transcribe = 0
        # Sentinel: fire first partial as soon as min_transcribe_seconds is met,
        # not after partial_interval seconds of wall-clock from process start.
        self._last_transcribe_time = -1e9
        self._current_hypothesis = ""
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
        engine._decoder = None
        engine._bytes_since_transcribe = 0
        engine._last_transcribe_time = -1e9
        engine._current_hypothesis = ""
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
                self._audio_buffer.extend(self._decoder.poll(force=True))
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
        self._format = container_format
        logger.info(
            "Transcription stream container restarted: format=%s",
            container_format,
        )

    def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
        self.ensure_loaded(blocking=False)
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
                    if len(self._pending_container_bytes) > 64_000:
                        logger.warning(
                            "No WebM/Ogg header after %d bytes; assuming raw pcm",
                            len(self._pending_container_bytes),
                        )
                        self._format = "pcm"
                        new_pcm = bytes(self._pending_container_bytes)
                        self._pending_container_bytes.clear()
                        self._audio_buffer.extend(new_pcm)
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
                self._audio_buffer.extend(new_pcm)
                self._bytes_since_transcribe += len(new_pcm)
        if not self._loaded or self._model is None:
            return flushed
        return flushed + self._maybe_transcribe()

    def finalize(self) -> list[TranscriptionSegment]:
        self.ensure_loaded()
        had_audio = (
            bool(self._audio_buffer)
            or self._decoder is not None
            or bool(self._pending_container_bytes)
        )
        if self._decoder is not None:
            self._audio_buffer.extend(self._decoder.poll(force=True))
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

    def _partial_interval_seconds(self) -> float:
        if self._device == "cpu":
            return self._config.cpu_partial_interval_seconds
        return self._config.partial_interval_seconds

    def _maybe_transcribe(self) -> list[TranscriptionSegment]:
        cfg = self._config
        bytes_per_second = cfg.bytes_per_second
        pending_seconds = len(self._audio_buffer) / bytes_per_second
        if pending_seconds < cfg.min_transcribe_seconds:
            return []

        tail_bytes = int(cfg.trailing_silence_seconds * bytes_per_second)
        trailing_silent = (
            len(self._audio_buffer) >= tail_bytes
            and self._energy.rms(bytes(self._audio_buffer[-tail_bytes:]))
            < cfg.silence_rms
        )

        if pending_seconds >= cfg.max_utterance_seconds:
            # Force a final commit instead of silently trimming forever —
            # otherwise continuous noise/speech never yields transcript:final.
            forced_end = True
        else:
            forced_end = False

        utterance_ended = trailing_silent or forced_end
        pcm = bytes(self._audio_buffer)
        if utterance_ended:
            body = (
                bytes(self._audio_buffer[:-tail_bytes])
                if trailing_silent and len(self._audio_buffer) > tail_bytes
                else bytes(self._audio_buffer)
            )
            if not body or not self._energy.buffer_has_speech(body):
                self._audio_buffer.clear()
                self._bytes_since_transcribe = 0
                self._current_hypothesis = ""
                return []
            pcm = body
        elif not self._energy.buffer_has_speech(pcm):
            if pending_seconds > 2.0:
                keep = int(0.5 * bytes_per_second)
                del self._audio_buffer[:-keep]
            self._bytes_since_transcribe = 0
            return []
        elif not self._energy.has_recent_speech(pcm) and not utterance_ended:
            return []

        now = time.monotonic()
        partial_interval = self._partial_interval_seconds()
        budget = get_partial_budget()
        if budget.enabled and not utterance_ended:
            budget.note_speaking(self._stream_key)
        partial_due = (
            partial_interval > 0
            and self._bytes_since_transcribe
            >= int(partial_interval * bytes_per_second)
            and (now - self._last_transcribe_time) >= partial_interval
        )
        if not (utterance_ended or partial_due):
            return []
        if not utterance_ended and not budget.allow(self._stream_key, partial_interval):
            # Global partial budget exhausted for this speaker: keep the byte
            # counter so the next chunk asks again. Finals never get here.
            return []

        pending_bytes = self._bytes_since_transcribe
        self._bytes_since_transcribe = 0
        self._last_transcribe_time = now
        # Partials: sliding window only (keeps GPU latency ~constant as speech grows).
        # Finals: full utterance body for accurate commit.
        infer_pcm = pcm
        if not utterance_ended:
            window_bytes = int(cfg.partial_window_seconds * bytes_per_second)
            if window_bytes > 0 and len(infer_pcm) > window_bytes:
                infer_pcm = infer_pcm[-window_bytes:]
        hypothesis = self._run_whisper(infer_pcm, is_final=utterance_ended)
        if hypothesis is None:
            # Partial skipped: a final (any session) holds the decoder. Keep the
            # last stable partial and the unconsumed byte count; the next
            # partial interval retries.
            self._bytes_since_transcribe += pending_bytes
            return []
        if utterance_ended:
            if hypothesis and self._current_hypothesis:
                hypothesis = prefer_stable_partial(
                    self._current_hypothesis, hypothesis
                )
            if hypothesis:
                self._append_deduplicated(hypothesis)
            elif self._current_hypothesis:
                # Last good partial if the final window was rejected.
                self._append_deduplicated(self._current_hypothesis)
            committed = " ".join(self._transcript_parts).strip()
            self._transcript_parts.clear()
            self._current_hypothesis = ""
            self._audio_buffer.clear()
            if not committed:
                return []
            cadence = self._finalize_cadence_metrics()
            return [
                TranscriptionSegment(
                    text=committed,
                    is_final=True,
                    detected_language=self._locked_language
                    or self._language_hint
                    or "unknown",
                    cadence=cadence,
                )
            ]

        self._current_hypothesis = hypothesis
        if not hypothesis:
            return []
        return [
            TranscriptionSegment(
                text=hypothesis,
                is_final=False,
                detected_language=self._locked_language
                or self._language_hint
                or "unknown",
            )
        ]

    def _transcribe_kwargs(
        self, language: str | None, *, is_final: bool = False
    ) -> dict[str, Any]:
        cfg = self._config
        # Partials must stay greedy (beam=1). Beam search on noise windows is
        # what causes 5–6s GPU spikes ("TEN I KENI…") before EOS.
        beam = beam_size_for_turn(beam_size=cfg.beam_size, is_final=is_final)
        kwargs: dict[str, Any] = {
            "language": language,
            "beam_size": beam,
            "vad_filter": cfg.vad_filter,
            # Never condition on prior decode text — stops hallucination loops.
            "condition_on_previous_text": False,
            "compression_ratio_threshold": cfg.compression_ratio_threshold,
            "no_speech_threshold": cfg.no_speech_threshold,
            "entropy_threshold": cfg.entropy_threshold,
            "log_prob_threshold": cfg.logprob_threshold,
            "temperature": 0.0,
            # Stable static stem + ≤5 hotwords — never full question text.
            "initial_prompt": self._initial_prompt(language),
        }
        if cfg.vad_filter:
            kwargs["vad_parameters"] = cfg.vad_parameters
        audio_ctx = partial_audio_ctx()
        if audio_ctx > 0:
            # pywhispercpp keeps decode params on the model between calls, so
            # finals must reset to the full context (0) explicitly.
            kwargs["audio_ctx"] = 0 if is_final else audio_ctx
        return kwargs

    def _partial_should_yield(self) -> bool:
        busy = getattr(self._model, "busy_for_partial", None)
        if not callable(busy):
            return False
        try:
            return busy() is True
        except Exception:  # noqa: BLE001
            return False

    def _run_whisper(self, pcm_data: bytes, *, is_final: bool = False) -> str | None:
        """Decode ``pcm_data``; returns None when a partial was skipped (busy)."""
        import numpy as np  # type: ignore[import-untyped]

        cfg = self._config
        if not is_final and self._partial_should_yield():
            # Cheap pre-check before trim/VAD work: finals have priority.
            return None
        try:
            pcm_data = self._energy.trim_silence(pcm_data)
            usable = usable_pcm_bytes(pcm_data, self._bytes_per_sample)
            if below_min_transcribe(
                usable,
                min_transcribe_seconds=cfg.min_transcribe_seconds,
                bytes_per_second=cfg.bytes_per_second,
            ):
                logger.debug(
                    "Whisper skip: trimmed audio %.2fs < min_transcribe %.2fs",
                    usable / cfg.bytes_per_second,
                    cfg.min_transcribe_seconds,
                )
                return ""

            # Gate 1 — RMS hard floor (ambient / near-silence never reaches GPU).
            if gate_rms_floor(
                self._energy,
                pcm_data,
                usable,
                infer_min_rms=cfg.infer_min_rms,
                duration_sec=usable / cfg.bytes_per_second,
                is_final=is_final,
            ):
                return ""
            window_rms = self._energy.rms(pcm_data[:usable])

            audio_array = np.frombuffer(pcm_data[:usable], dtype=np.int16)
            audio_input = audio_array.astype(np.float32) / 32768.0

            # Gate 2 — Silero: require real speech regions + max_prob floor,
            # weak-signal / noise-spike gates, then re-check speech-slice RMS.
            if cfg.vad_filter and self._vad is not None:
                gated = apply_silero_speech_gate(
                    vad=self._vad,
                    energy=self._energy,
                    audio_input=audio_input,
                    np=np,
                    infer_min_rms=cfg.infer_min_rms,
                    infer_min_vad_prob=cfg.infer_min_vad_prob,
                    min_speech_seconds=cfg.min_speech_seconds,
                    sample_rate=cfg.sample_rate,
                    is_final=is_final,
                    window_rms=window_rms,
                    noise_spike_rms=cfg.noise_spike_rms,
                    noise_spike_max_sec=cfg.noise_spike_max_sec,
                    noise_spike_min_vad_prob=cfg.noise_spike_min_vad_prob,
                    weak_signal_rms_max=cfg.weak_signal_rms_max,
                    weak_signal_min_vad_prob=cfg.weak_signal_min_vad_prob,
                )
                if gated is None:
                    return ""
                audio_input = gated
            elif gate_noise_spike(
                window_rms=window_rms,
                duration_sec=usable / cfg.bytes_per_second,
                max_vad_prob=0.0,
                noise_spike_rms=cfg.noise_spike_rms,
                noise_spike_max_sec=cfg.noise_spike_max_sec,
                noise_spike_min_vad_prob=cfg.noise_spike_min_vad_prob,
                is_final=is_final,
            ):
                # VAD off / unavailable: still block pure energy spikes.
                return ""

            logger.info(
                "whisper.cpp infer start (%.1fs audio is_final=%s device=%s rms=%.0f)",
                audio_input.size / cfg.sample_rate,
                is_final,
                self._device,
                window_rms,
            )

            # Decode uses only the *locked* language (eager when force_language,
            # else None until auto-detected). Session hint also feeds the
            # initial-prompt prior via _transcribe_kwargs → _initial_prompt.
            language = self._locked_language
            priority = PRIORITY_FINAL if is_final else PRIORITY_PARTIAL
            segments, info = self._model.transcribe(  # type: ignore[union-attr]
                audio_input,
                priority=priority,
                **self._transcribe_kwargs(language, is_final=is_final),
            )
            segment_list = list(segments)

            if language is None:
                whisper_language = getattr(info, "language", None)
                whisper_prob = float(
                    getattr(info, "language_probability", 0.0) or 0.0
                )
                resolved = self._resolve_supported_language(info)
                # Low-confidence lock (e.g. 0.49) permanently forces the wrong
                # language and garbles the rest of the session — wait for a
                # clearer signal before locking.
                if resolved is not None and whisper_prob >= 0.65:
                    self._locked_language = resolved
                    self._cached_initial_prompt = None
                    logger.info(
                        "Transcription language locked to '%s' "
                        "(whisper detected '%s' with probability %.2f)",
                        self._locked_language,
                        whisper_language,
                        whisper_prob,
                    )
                elif resolved is not None:
                    logger.info(
                        "Deferring language lock (detected '%s' prob=%.2f < 0.65)",
                        whisper_language,
                        whisper_prob,
                    )
                if (
                    self._locked_language is not None
                    and whisper_language != self._locked_language
                    and segment_list
                ):
                    if not is_final:
                        # Partials never pay for a second decode: the language is
                        # now locked, so the next partial decodes correctly, and
                        # wrong-language text must not reach the UI meanwhile.
                        logger.info(
                            "Dropping partial decoded as '%s' (locked '%s'); "
                            "no re-decode for partials",
                            whisper_language,
                            self._locked_language,
                        )
                        return ""
                    segments, info = self._model.transcribe(  # type: ignore[union-attr]
                        audio_input,
                        priority=PRIORITY_FINAL,
                        **self._transcribe_kwargs(
                            self._locked_language, is_final=is_final
                        ),
                    )
                    segment_list = list(segments)

            accepted: list[str] = []
            accepted_timing: list[dict[str, Any]] = []
            rejected_dbg: list[str] = []
            # Partial and final share this acceptance path — no is_final bypass.
            # Filter RAW segment.text before join/normalize so short finals like
            # "Hvernig hann hann?" cannot slip after a longer degenerate partial.
            for segment in segment_list:
                no_speech = getattr(segment, "no_speech_prob", None)
                avg_logprob = getattr(segment, "avg_logprob", None)
                text = str(getattr(segment, "text", "")).strip()
                if (
                    isinstance(no_speech, (int, float))
                    and no_speech > cfg.segment_no_speech_reject
                ):
                    rejected_dbg.append(
                        f"no_speech={no_speech:.2f} text={text[:40]!r}"
                    )
                    continue
                # Hard logprob floor — noise hallucinations are low-confidence.
                # No soft-keep: short filler guesses must not reach RouteNextTurn.
                if (
                    isinstance(avg_logprob, (int, float))
                    and avg_logprob < cfg.logprob_threshold
                ):
                    rejected_dbg.append(
                        f"logprob={avg_logprob:.2f} text={text[:40]!r}"
                    )
                    continue
                if text and not is_degenerate_hypothesis(text):
                    if (
                        self._locked_language == "vi"
                        and is_latin_dominant_under_vi_lock(text)
                    ):
                        rejected_dbg.append(
                            f"vi_lock_latin text={text[:40]!r}"
                        )
                        continue
                    accepted.append(text)
                    if is_final:
                        accepted_timing.append(
                            {
                                "text": text,
                                "start": float(getattr(segment, "start", 0.0) or 0.0),
                                "end": float(getattr(segment, "end", 0.0) or 0.0),
                            }
                        )
                elif text:
                    rejected_dbg.append(f"degenerate text={text[:40]!r}")

            result = normalize_hypothesis(" ".join(accepted))
            audio_s = usable / cfg.bytes_per_second
            if is_final:
                self._last_timing_segments = accepted_timing
                self._last_audio_duration_sec = float(
                    audio_input.size / cfg.sample_rate
                )
            if result and (
                is_degenerate_hypothesis(result)
                or (
                    self._locked_language == "vi"
                    and is_latin_dominant_under_vi_lock(result)
                )
            ):
                logger.info(
                    "Rejected degenerate Whisper hypothesis (%.1fs audio): %s",
                    audio_s,
                    result[:120],
                )
                return ""
            if result:
                logger.info(
                    "Whisper hypothesis (%.1fs audio): %s",
                    audio_s,
                    result[:200],
                )
            elif segment_list:
                logger.info(
                    "Whisper returned %d segment(s) but none accepted (%.1fs audio): %s",
                    len(segment_list),
                    audio_s,
                    "; ".join(rejected_dbg[:4]) or "(empty texts)",
                )
            if is_final and self._vad is not None:
                self._vad.reset_state()
            return result
        except InferenceBusy:
            logger.debug("Partial decode skipped: whisper.cpp busy with a final")
            return None
        except Exception as exc:
            logger.error("whisper.cpp transcription error: %s", exc)
            return ""

    def _finalize_cadence_metrics(self) -> dict[str, Any] | None:
        """Analyze cadence from the last final Whisper timing window."""
        timing = list(self._last_timing_segments)
        duration = float(self._last_audio_duration_sec or 0.0)
        if not timing:
            # Fallback: derive duration from committed text alone is not useful.
            self.last_cadence_metrics = None
            return None
        if duration <= 0:
            try:
                duration = max(
                    0.0,
                    float(timing[-1]["end"]) - float(timing[0]["start"]),
                )
            except (KeyError, TypeError, ValueError, IndexError):
                duration = 0.0
        metrics = analyze_speech_cadence(timing, duration)
        self.last_cadence_metrics = metrics
        self._last_timing_segments = []
        self._last_audio_duration_sec = 0.0
        return metrics

    def _append_deduplicated(self, text: str) -> None:
        if not self._transcript_parts:
            self._transcript_parts.append(text)
            return
        previous_words = " ".join(self._transcript_parts).split()
        current_words = text.split()
        max_overlap = min(len(previous_words), len(current_words), 20)
        overlap = 0
        for size in range(max_overlap, 0, -1):
            previous_tail = [
                word.casefold().strip(".,!?;:") for word in previous_words[-size:]
            ]
            current_head = [
                word.casefold().strip(".,!?;:") for word in current_words[:size]
            ]
            if previous_tail == current_head:
                overlap = size
                break
        remainder = " ".join(current_words[overlap:]).strip()
        if remainder:
            self._transcript_parts.append(remainder)

    @staticmethod
    def _resolve_supported_language(info: object) -> str | None:
        detected = getattr(info, "language", None)
        if detected in SUPPORTED_LANGUAGES:
            return detected
        all_probs = getattr(info, "all_language_probs", None) or []
        supported_probs = [
            (lang, prob) for lang, prob in all_probs if lang in SUPPORTED_LANGUAGES
        ]
        if supported_probs:
            return max(supported_probs, key=lambda item: item[1])[0]
        return None

    def _reset_stream_state(self) -> None:
        if self._decoder is not None:
            self._decoder.close()
            self._decoder = None
        self._audio_buffer.clear()
        self._format = None
        self._bytes_since_transcribe = 0
        self._last_transcribe_time = -1e9
        self._current_hypothesis = ""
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
        self._reset_stream_state()
        self.last_cadence_metrics = None
