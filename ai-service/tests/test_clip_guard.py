"""Unit tests for server-side clip detection and soft de-clip.

Verifies that a hot/clipped assembled answer is detected, that clipped runs are
softened, and that a proper RIFF WAV is written for the offline STT path.
"""

from __future__ import annotations

import os
import sys
import wave
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audio.clip_guard import (  # noqa: E402
    CLIP_FRACTION_FLAG,
    ClipStats,
    measure_clipping,
    prepare_for_offline,
    read_pcm16,
    soft_declip,
    write_wav16k_mono,
)

SAMPLE_RATE = 16_000


def _sine_i16(seconds: float = 1.0, amp: float = 0.5, freq: float = 220.0) -> np.ndarray:
    t = np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE
    return np.round(amp * 32767.0 * np.sin(2 * np.pi * freq * t)).astype("<i2")


def _overdriven_i16(seconds: float = 1.0, gain: float = 4.0) -> np.ndarray:
    """A sine driven far past full-scale then hard-limited to the int16 rails."""
    t = np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE
    x = gain * np.sin(2 * np.pi * 220.0 * t)
    x = np.clip(x, -1.0, 1.0)
    return np.round(x * 32767.0).astype("<i2")


def test_measure_clean_sine_not_clipped() -> None:
    stats = measure_clipping(_sine_i16(amp=0.5))
    assert stats.clip_fraction == pytest.approx(0.0, abs=1e-4)
    assert stats.clipped is False
    assert stats.peak == pytest.approx(0.5, abs=0.01)


def test_measure_overdriven_is_clipped() -> None:
    stats = measure_clipping(_overdriven_i16(gain=4.0))
    # A 4x overdriven sine spends a large fraction of each cycle pinned.
    assert stats.clip_fraction > CLIP_FRACTION_FLAG
    assert stats.clipped is True
    assert stats.peak == pytest.approx(1.0, abs=1e-3)


def test_measure_empty() -> None:
    stats = measure_clipping(np.array([], dtype="<i2"))
    assert stats == ClipStats(
        clip_fraction=0.0, peak=0.0, rms=0.0, clipped=False, hot=False
    )


def test_measure_over_hot_without_hard_clipping() -> None:
    # A loud sine at 0.9 FS never pins the rails but its RMS (~0.64) is far above
    # conversational speech — this is the brick-wall/over-hot case that drives
    # Whisper into repetition loops even though hard-clip detection stays quiet.
    stats = measure_clipping(_sine_i16(amp=0.9))
    assert stats.clipped is False
    assert stats.hot is True
    assert stats.degraded is True


def test_measure_normal_level_not_hot() -> None:
    stats = measure_clipping(_sine_i16(amp=0.35))
    assert stats.clipped is False
    assert stats.hot is False
    assert stats.degraded is False


def test_soft_declip_softens_flat_top() -> None:
    # Build a signal with an explicit clipped run in the middle.
    samples = np.array(
        [0, 16000, 32767, 32767, 32767, 16000, 0, -16000, -32768, -16000, 0],
        dtype="<i2",
    )
    out = soft_declip(samples)
    # Interior of the positive clipped run must drop below the rail (reconstructed).
    rail = (32767 - 4) / 32767.0
    assert out[3] < rail
    # Monotone-ish interpolation: middle sample is between its declipped neighbours.
    assert out[2] >= out[3] or out[3] <= out[4]


def test_soft_declip_noop_when_clean() -> None:
    samples = _sine_i16(amp=0.3)
    out = soft_declip(samples)
    np.testing.assert_allclose(out, samples.astype(np.float32) / 32767.0, atol=1e-6)


def test_read_pcm16_raw_and_riff_roundtrip(tmp_path: Path) -> None:
    samples = _sine_i16(seconds=0.25, amp=0.4)

    raw = tmp_path / "raw.pcm"
    raw.write_bytes(samples.tobytes())
    assert np.array_equal(read_pcm16(raw), samples)

    riff = tmp_path / "proper.wav"
    write_wav16k_mono(riff, samples)
    assert np.array_equal(read_pcm16(riff), samples)


def test_prepare_for_offline_writes_valid_wav_and_flags_clipping(tmp_path: Path) -> None:
    samples = _overdriven_i16(seconds=0.5, gain=4.0)
    src = tmp_path / "answer.wav"  # headerless raw, despite the extension
    src.write_bytes(samples.tobytes())
    dest = tmp_path / "answer.stt.wav"

    stats = prepare_for_offline(src, dest)

    assert stats.clipped is True
    assert stats.clip_fraction > CLIP_FRACTION_FLAG

    # Destination must be a real RIFF WAV readable by wave, mono @ 16 kHz.
    with wave.open(str(dest), "rb") as wf:
        assert wf.getnchannels() == 1
        assert wf.getframerate() == SAMPLE_RATE
        assert wf.getsampwidth() == 2
        assert wf.getnframes() == samples.size

    # After de-clip + normalize the peak sits near the -3 dBFS target, not the rail.
    out = read_pcm16(dest)
    assert np.abs(out).max() / 32767.0 < 0.95


def test_prepare_for_offline_clean_input_normalizes(tmp_path: Path) -> None:
    samples = _sine_i16(seconds=0.25, amp=0.2)
    src = tmp_path / "clean.pcm"
    src.write_bytes(samples.tobytes())
    dest = tmp_path / "clean.stt.wav"

    stats = prepare_for_offline(src, dest)

    assert stats.clipped is False
    out = read_pcm16(dest)
    # Quiet input is brought up toward the -3 dBFS headroom target.
    assert np.abs(out).max() / 32767.0 == pytest.approx(0.7079, abs=0.02)
