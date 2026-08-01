"""Unit tests for STT infer gates (RMS / Silero / noise-spike)."""

from __future__ import annotations

from audio.transcription.whisper_policy import gate_noise_spike, gate_rms_floor


class _Energy:
    def __init__(self, value: float) -> None:
        self._value = value

    def rms(self, pcm: bytes) -> float:  # noqa: ARG002
        return self._value


def test_gate_rms_floor_skips_quiet_windows() -> None:
    assert gate_rms_floor(
        _Energy(200),
        b"\x00\x01" * 100,
        200,
        infer_min_rms=400,
        duration_sec=1.0,
        is_final=True,
    )
    assert not gate_rms_floor(
        _Energy(800),
        b"\x00\x40" * 100,
        200,
        infer_min_rms=400,
        duration_sec=1.0,
        is_final=True,
    )


def test_gate_noise_spike_drops_short_loud_low_vad() -> None:
    assert gate_noise_spike(
        window_rms=2500,
        duration_sec=0.9,
        max_vad_prob=0.70,
        noise_spike_rms=2000,
        noise_spike_max_sec=1.2,
        noise_spike_min_vad_prob=0.85,
        is_final=True,
    )


def test_gate_noise_spike_keeps_short_loud_with_strong_vad() -> None:
    assert not gate_noise_spike(
        window_rms=2500,
        duration_sec=0.9,
        max_vad_prob=0.92,
        noise_spike_rms=2000,
        noise_spike_max_sec=1.2,
        noise_spike_min_vad_prob=0.85,
        is_final=True,
    )


def test_gate_noise_spike_ignores_long_windows() -> None:
    assert not gate_noise_spike(
        window_rms=3000,
        duration_sec=2.5,
        max_vad_prob=0.60,
        noise_spike_rms=2000,
        noise_spike_max_sec=1.2,
        noise_spike_min_vad_prob=0.85,
        is_final=False,
    )
