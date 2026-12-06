"""whisper.cpp decode path for the streaming Whisper engine.

Infer gates (RMS / Silero / noise spike), language locking, segment
acceptance and degenerate-hypothesis rejection.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from ..config import SUPPORTED_LANGUAGES
from ..hallucination_phrases import _VI_DIACRITIC_RE
from ..hypothesis import (
    is_degenerate_hypothesis,
    is_hallucination_phrase,
    is_latin_dominant_under_vi_lock,
    is_prompt_echo,
    normalize_hypothesis,
    prompt_echo_stats,
)
from .stt_confidence import is_low_confidence, text_compression_ratio
from ..whisper_policy import (
    apply_silero_speech_gate,
    beam_size_for_turn,
    below_min_transcribe,
    gate_noise_spike,
    gate_rms_floor,
    usable_pcm_bytes,
)
from .partial_budget import partial_audio_ctx
from .whisper_cpp import PRIORITY_FINAL, PRIORITY_PARTIAL, InferenceBusy

if TYPE_CHECKING:
    from ..config import StreamConfig
    from ..energy import SpeechEnergyAnalyzer
    from ..vad.silero import SileroVadOnnx

# Same logger name as before the split so log routing/filters are unchanged.
logger = logging.getLogger(f"{__package__}.whisper")

# Backend-reported no-speech probability above which a segment is dropped.
# whisper.cpp has no such field (the adapter only reports 1.0 for empty text),
# so this is a fixed guard for CT2-shaped backends, not an admin setting.
SEGMENT_NO_SPEECH_REJECT = 0.85


class WhisperDecodeMixin:
    """Single-window decode against the shared whisper.cpp model."""

    # Owned and initialised by WhisperTranscriptionEngine.
    _config: StreamConfig
    _energy: SpeechEnergyAnalyzer
    _model: Any
    _device: str
    _bytes_per_sample: int
    _vad: SileroVadOnnx | None
    _locked_language: str | None
    _cached_initial_prompt: str | None
    _last_timing_segments: list[dict[str, Any]]
    _last_audio_duration_sec: float

    if TYPE_CHECKING:  # provided by WhisperTranscriptionEngine

        def _initial_prompt(self, language: str | None) -> str: ...

    def _transcribe_kwargs(
        self,
        language: str | None,
        *,
        is_final: bool = False,
        audio_seconds: float | None = None,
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
        # pywhispercpp keeps decode params on the model between calls, so both
        # are sent on EVERY call: finals reset to full context (0) / no token cap.
        kwargs["audio_ctx"] = 0 if is_final else partial_audio_ctx()
        if is_final or audio_seconds is None:
            kwargs["max_tokens"] = 0
        else:
            # Bounds a runaway decode loop ("U U U...") on a partial.
            kwargs["max_tokens"] = int(audio_seconds * 10) + 20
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
            audio_seconds = audio_input.size / cfg.sample_rate
            decode_kwargs = self._transcribe_kwargs(
                language, is_final=is_final, audio_seconds=audio_seconds
            )
            segments, info = self._model.transcribe(  # type: ignore[union-attr]
                audio_input, priority=priority, **decode_kwargs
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
                    decode_kwargs = self._transcribe_kwargs(
                        self._locked_language,
                        is_final=is_final,
                        audio_seconds=audio_seconds,
                    )
                    segments, info = self._model.transcribe(  # type: ignore[union-attr]
                        audio_input, priority=PRIORITY_FINAL, **decode_kwargs
                    )
                    segment_list = list(segments)

            # Partial and final share this acceptance path — no is_final bypass.
            # Filter RAW segment.text before join/normalize so short finals like
            # "Hvernig hann hann?" cannot slip after a longer degenerate partial.
            # F9: echo detection uses the prompt of THIS decode (not a cached one).
            prompt = str(decode_kwargs.get("initial_prompt") or "")
            kept, rejected_dbg = self._accept_segments(
                segment_list, audio_input, is_final=is_final, prompt=prompt
            )
            accepted = [item["text"] for item in kept]
            accepted_timing = [
                {"text": item["text"], "start": item["start"], "end": item["end"]}
                for item in kept
            ]
            result = normalize_hypothesis(" ".join(accepted))
            audio_s = usable / cfg.bytes_per_second
            if is_final:
                self._last_timing_segments = accepted_timing
                self._last_audio_duration_sec = float(
                    audio_input.size / cfg.sample_rate
                )
            if result and (
                is_degenerate_hypothesis(
                    result,
                    max_consecutive_repeat=cfg.repetition_max_repeat,
                    prompt=prompt,
                )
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
                if is_final and is_hallucination_phrase(result):
                    self._confidence_tracker().note_hallucination_dropped()
                self._log_prompt_echo(result, prompt)
                return ""
            if is_final and result:
                self._record_final_confidence(kept)
            if result:
                logger.info(
                    "Whisper hypothesis (%.1fs audio): %s",
                    audio_s,
                    result[:200],
                )
                if rejected_dbg:
                    # A dropped segment inside an accepted utterance loses the
                    # candidate's words silently — always say why.
                    logger.info(
                        "Whisper dropped %d of %d segment(s) (%.1fs audio, final=%s): %s",
                        len(rejected_dbg), len(segment_list), audio_s, is_final,
                        "; ".join(rejected_dbg[:4]),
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

    @staticmethod
    def _log_prompt_echo(text: str, prompt: str) -> None:
        """INFO line (counts only, never transcript text) when F9 dropped ``text``."""
        if is_prompt_echo(text, prompt):
            count, coverage = prompt_echo_stats(text, prompt)
            logger.info("prompt_echo_rejected tokens=%d coverage=%.2f", count, coverage)

    def _accept_segments(
        self,
        segment_list: list[Any],
        audio_input: Any,
        *,
        is_final: bool,
        prompt: str = "",
    ) -> tuple[list[dict[str, Any]], list[str]]:
        """Keep real speech; drop only hallucinations, loops and silent guesses.

        A low ``avg_logprob`` alone no longer drops a segment (quiet/accented
        speech scores low): it is kept and marked lowConfidence, and dropped
        only when the segment's own audio is silent. Under a Vietnamese lock,
        a Latin segment is kept when the utterance has Vietnamese elsewhere
        (code-switching), unless it is a known hallucination.
        """
        cfg = self._config
        candidates: list[dict[str, Any]] = []
        rejected: list[str] = []
        for segment in segment_list:
            text = str(getattr(segment, "text", "")).strip()
            if not text:
                continue
            no_speech = getattr(segment, "no_speech_prob", None)
            if isinstance(no_speech, (int, float)) and no_speech > SEGMENT_NO_SPEECH_REJECT:
                rejected.append(f"no_speech={no_speech:.2f} text={text[:40]!r}")
                continue
            avg_logprob = getattr(segment, "avg_logprob", None)
            start = float(getattr(segment, "start", 0.0) or 0.0)
            end = float(getattr(segment, "end", 0.0) or 0.0)
            if is_degenerate_hypothesis(
                text, max_consecutive_repeat=cfg.repetition_max_repeat, prompt=prompt
            ):
                if is_final and is_hallucination_phrase(text):
                    self._confidence_tracker().note_hallucination_dropped()
                self._log_prompt_echo(text, prompt)
                rejected.append(f"degenerate text={text[:40]!r}")
                continue
            below_floor = (
                isinstance(avg_logprob, (int, float))
                and avg_logprob < cfg.logprob_threshold
            )
            if below_floor and self._segment_is_silent(audio_input, start, end):
                rejected.append(f"logprob={avg_logprob:.2f}+silent text={text[:40]!r}")
                continue
            low = is_low_confidence(
                avg_logprob,
                text_compression_ratio(text),
                low_confidence_logprob=cfg.low_confidence_logprob,
                compression_ratio_threshold=cfg.compression_ratio_threshold,
            )
            candidates.append(
                {
                    "text": text,
                    "start": start,
                    "end": end,
                    "avg_logprob": avg_logprob,
                    "low_confidence": low,
                }
            )
        if self._locked_language != "vi":
            return candidates, rejected
        has_vi = any(_VI_DIACRITIC_RE.search(c["text"]) for c in candidates)
        kept: list[dict[str, Any]] = []
        for item in candidates:
            if is_latin_dominant_under_vi_lock(
                item["text"], utterance_has_vietnamese=has_vi
            ):
                rejected.append(f"vi_lock_latin text={item['text'][:40]!r}")
                continue
            kept.append(item)
        return kept, rejected

    def _segment_is_silent(self, audio_input: Any, start: float, end: float) -> bool:
        """True when the segment's audio slice carries no speech energy."""
        try:
            rate = self._config.sample_rate
            lo = max(0, int(start * rate))
            hi = min(int(audio_input.size), int(end * rate)) if end > start else lo
            if hi - lo < int(0.05 * rate):
                return True
            chunk = audio_input[lo:hi]
            rms = float((chunk.astype("float64") ** 2).mean() ** 0.5) * 32768.0
            return rms < self._config.silence_rms
        except Exception:  # noqa: BLE001 — never drop on a measurement error
            return False

    def _record_final_confidence(self, kept: list[dict[str, Any]]) -> None:
        tracker = self._confidence_tracker()
        offset_ms = self._window_offset_ms()
        for item in kept:
            tracker.record(
                text=item["text"],
                start_ms=offset_ms + int(item["start"] * 1000),
                end_ms=offset_ms + int(item["end"] * 1000),
                avg_logprob=item["avg_logprob"],
                low_confidence=item["low_confidence"],
            )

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

