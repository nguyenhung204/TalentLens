"""Infer / VAD gate helpers for WhisperTranscriptionEngine."""

from __future__ import annotations

import logging
from typing import Any, Protocol

logger = logging.getLogger(__name__)


class _EnergyLike(Protocol):
    def rms(self, pcm: bytes) -> float: ...


class _VadLike(Protocol):
    last_max_prob: float

    def reset_state(self) -> None: ...

    def trim_speech(self, audio_input: Any) -> Any: ...


class _ConfigLike(Protocol):
    infer_min_rms: float
    infer_min_vad_prob: float
    vad_filter: bool
    min_speech_seconds: float
    sample_rate: int
    bytes_per_sample: int
    min_transcribe_seconds: float
    bytes_per_second: float


def usable_pcm_bytes(pcm_data: bytes, bytes_per_sample: int) -> int:
    """Bytes aligned to sample width after silence trim."""
    return len(pcm_data) - (len(pcm_data) % bytes_per_sample)


def below_min_transcribe(
    usable: int,
    *,
    min_transcribe_seconds: float,
    bytes_per_second: float,
) -> bool:
    min_bytes = int(min_transcribe_seconds * bytes_per_second)
    return usable < min_bytes


def gate_rms_floor(
    energy: _EnergyLike,
    pcm_data: bytes,
    usable: int,
    *,
    infer_min_rms: float,
    duration_sec: float,
    is_final: bool,
) -> bool:
    """Return True if audio should be skipped (RMS below floor)."""
    window_rms = energy.rms(pcm_data[:usable])
    if window_rms < infer_min_rms:
        logger.info(
            "Infer skip: RMS=%.0f < %.0f (%.1fs is_final=%s)",
            window_rms,
            infer_min_rms,
            duration_sec,
            is_final,
        )
        return True
    return False


def gate_noise_spike(
    *,
    window_rms: float,
    duration_sec: float,
    max_vad_prob: float,
    noise_spike_rms: float,
    noise_spike_max_sec: float,
    noise_spike_min_vad_prob: float,
    is_final: bool,
) -> bool:
    """Return True to skip short, very-loud bursts without strong speech evidence.

    Chair scrapes and bangs produce high RMS for <~1s with middling Silero
    scores; Whisper large-v3 turns those into conversational hallucinations.
    """
    if (
        duration_sec <= noise_spike_max_sec
        and window_rms >= noise_spike_rms
        and max_vad_prob < noise_spike_min_vad_prob
    ):
        logger.info(
            "Infer skip: noise spike RMS=%.0f≥%.0f duration=%.2fs "
            "vad=%.3f<%.2f (is_final=%s)",
            window_rms,
            noise_spike_rms,
            duration_sec,
            max_vad_prob,
            noise_spike_min_vad_prob,
            is_final,
        )
        return True
    return False


def gate_weak_signal(
    *,
    window_rms: float,
    max_vad_prob: float,
    weak_signal_rms_max: float,
    weak_signal_min_vad_prob: float,
    duration_sec: float,
    is_final: bool,
) -> bool:
    """Return True to skip mid-RMS ambient without strong Silero confidence.

    Hard RMS floor alone misses YouTube-CTA / hiss windows at ~1300–1800 RMS
    that still clear infer_min_vad_prob=0.75. Require high VAD for weak energy.
    """
    if (
        window_rms < weak_signal_rms_max
        and max_vad_prob < weak_signal_min_vad_prob
    ):
        logger.info(
            "Infer skip: weak signal RMS=%.0f<%.0f vad=%.3f<%.2f "
            "(%.1fs is_final=%s)",
            window_rms,
            weak_signal_rms_max,
            max_vad_prob,
            weak_signal_min_vad_prob,
            duration_sec,
            is_final,
        )
        return True
    return False


def apply_silero_speech_gate(
    *,
    vad: _VadLike,
    energy: _EnergyLike,
    audio_input: Any,
    np: Any,
    infer_min_rms: float,
    infer_min_vad_prob: float,
    min_speech_seconds: float,
    sample_rate: int,
    is_final: bool,
    window_rms: float | None = None,
    noise_spike_rms: float = 2000.0,
    noise_spike_max_sec: float = 1.2,
    noise_spike_min_vad_prob: float = 0.85,
    weak_signal_rms_max: float = 1800.0,
    weak_signal_min_vad_prob: float = 0.90,
) -> Any | None:
    """Trim with Silero and re-check RMS. Returns audio float32 or None to skip."""
    vad.reset_state()
    trimmed = vad.trim_speech(audio_input)
    max_prob = float(getattr(vad, "last_max_prob", 0.0) or 0.0)
    duration_sec = float(audio_input.size) / float(sample_rate)
    min_speech_samples = int(min_speech_seconds * sample_rate)
    if trimmed.size == 0 or max_prob < infer_min_vad_prob:
        logger.info(
            "Infer skip: Silero max_prob=%.3f < %.2f or empty trim "
            "(%.1fs is_final=%s)",
            max_prob,
            infer_min_vad_prob,
            duration_sec,
            is_final,
        )
        return None
    rms_for_gate = (
        float(window_rms)
        if window_rms is not None
        else float(energy.rms(
            (np.clip(audio_input, -1.0, 1.0) * 32767.0)
            .astype(np.int16)
            .tobytes()
        ))
    )
    if gate_weak_signal(
        window_rms=rms_for_gate,
        max_vad_prob=max_prob,
        weak_signal_rms_max=weak_signal_rms_max,
        weak_signal_min_vad_prob=weak_signal_min_vad_prob,
        duration_sec=duration_sec,
        is_final=is_final,
    ):
        return None
    if gate_noise_spike(
        window_rms=rms_for_gate,
        duration_sec=duration_sec,
        max_vad_prob=max_prob,
        noise_spike_rms=noise_spike_rms,
        noise_spike_max_sec=noise_spike_max_sec,
        noise_spike_min_vad_prob=noise_spike_min_vad_prob,
        is_final=is_final,
    ):
        return None
    if trimmed.size >= min_speech_samples:
        audio_input = trimmed
        speech_i16 = (np.clip(audio_input, -1.0, 1.0) * 32767.0).astype(np.int16)
        speech_rms = energy.rms(speech_i16.tobytes())
        if speech_rms < infer_min_rms:
            logger.info(
                "Infer skip: speech-slice RMS=%.0f < %.0f (is_final=%s)",
                speech_rms,
                infer_min_rms,
                is_final,
            )
            return None
    return audio_input


def beam_size_for_turn(*, beam_size: int, is_final: bool) -> int:
    """Partials stay greedy (beam=1); finals may use configured beam."""
    return max(1, int(beam_size)) if is_final else 1
