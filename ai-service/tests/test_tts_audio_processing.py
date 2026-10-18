"""Clip-safety and pack-cadence tests for streamed VieNeu synthesis."""

from __future__ import annotations

import io
import sys
import wave
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from audio.synthesis.audio_processing import (  # noqa: E402
    SOFT_LIMIT_KNEE,
    UtteranceGain,
    float32_to_wav_pcm16,
    soft_limit,
)
from audio.synthesis.engines.vieneu import VieNeuTTSEngine  # noqa: E402


def np_approx(value: float, tol: float = 1e-3):
    return pytest.approx(value, abs=tol)

SR = 48_000


def _sine(seconds: float, amplitude: float, freq: float = 220.0) -> np.ndarray:
    t = np.arange(int(seconds * SR), dtype=np.float32) / SR
    return (amplitude * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def _decode(wav: bytes) -> np.ndarray:
    with wave.open(io.BytesIO(wav), "rb") as reader:
        frames = reader.readframes(reader.getnframes())
    return np.frombuffer(frames, dtype=np.int16)


def _max_flat_top_run(pcm: np.ndarray) -> int:
    """Longest run of consecutive full-scale samples (a hard-clip signature)."""
    full_scale = np.abs(pcm.astype(np.int32)) >= 32767
    best = run = 0
    for flag in full_scale:
        run = run + 1 if flag else 0
        best = max(best, run)
    return best


def test_soft_limit_is_transparent_below_knee_and_bounded_above():
    audio = np.array([0.0, 0.5, -0.85, SOFT_LIMIT_KNEE, 1.2, -3.0, 10.0])
    limited = soft_limit(audio)
    np.testing.assert_allclose(limited[:4], audio[:4], atol=1e-7)
    assert float(np.max(np.abs(limited))) <= 1.0
    # Monotonic: louder input never maps to quieter output.
    assert limited[4] < limited[6]
    assert limited[5] < -SOFT_LIMIT_KNEE


def test_quiet_first_pack_then_loud_pack_never_exceeds_full_scale():
    # Quiet onset freezes a large gain (0.88 / 0.1 = 8.8 → clamped to 4.0);
    # the next pack is 0.4 peak → 1.6 after gain, i.e. hard clip before the fix.
    gain = UtteranceGain(0.88)
    first = gain.apply(_sine(0.8, 0.1), SR)
    second = gain.apply(_sine(1.5, 0.4), SR)
    assert float(np.max(np.abs(first))) <= 0.88 + 1e-6
    wav_second = float32_to_wav_pcm16(second, SR, gain=1.0)
    pcm = _decode(wav_second)
    assert _max_flat_top_run(pcm) <= 1
    assert int(np.max(np.abs(pcm.astype(np.int32)))) <= 32767
    # After the 20 ms ramp the steady level is back at the target peak.
    steady = second[int(0.05 * SR) :]
    assert float(np.max(np.abs(steady))) <= 0.88 + 1e-3


def test_gain_ramp_down_is_continuous_at_the_pack_seam():
    gain = UtteranceGain(0.88)
    gain.apply(_sine(0.8, 0.2), SR)  # gain = 4.4 → clamped 4.0
    loud = np.full(4800, 0.5, dtype=np.float32)
    out = gain.apply(loud, SR)
    # First sample still uses the previous gain (no level step at the seam),
    # then the envelope slides down to target / peak.
    assert out[0] == np.float32(0.5 * 4.0)
    assert out[-1] == np.float32(0.88)
    assert np.all(np.diff(out) <= 1e-6)


def test_gain_stays_frozen_when_later_pack_fits():
    gain = UtteranceGain(0.88)
    gain.apply(_sine(0.8, 0.44), SR)  # gain = 2.0
    out = gain.apply(_sine(1.5, 0.3), SR)
    assert float(np.max(np.abs(out))) == np_approx(0.6)


def test_float32_to_wav_pcm16_soft_limits_instead_of_hard_clipping():
    hot = _sine(0.2, 1.5)
    pcm = _decode(float32_to_wav_pcm16(hot, SR, gain=1.0))
    assert _max_flat_top_run(pcm) <= 1


class _StreamEngine:
    sample_rate = SR

    def __init__(self, frames: list[np.ndarray]) -> None:
        self._frames = frames

    def infer_stream(self, text: str, **kwargs):  # noqa: ARG002
        yield from self._frames

    def infer(self, text: str, **kwargs):  # noqa: ARG002
        return np.zeros(4800, dtype=np.float32)


def _pack_seconds(wavs: list[bytes]) -> list[float]:
    return [round(_decode(w).size / SR, 2) for w in wavs]


def test_stream_cadence_ramps_second_pack_to_first_pack_size():
    # 5 s of audio in 0.1 s frames. Second pack must not exceed the audio
    # already emitted, so it arrives before pack 1 drains for RTF < 1.
    frames = [_sine(0.1, 0.3) for _ in range(50)]
    engine = VieNeuTTSEngine(engine=_StreamEngine(frames), sample_rate=SR)
    wavs = list(engine.synthesize_stream("Xin chao tat ca moi nguoi.", voice_hint="vi"))
    sizes = _pack_seconds(wavs)
    assert sizes[0] == np_approx(0.8, 0.02)
    assert sizes[1] == np_approx(0.8, 0.02)
    assert sizes[2] == np_approx(1.5, 0.02)
    assert abs(sum(sizes) - 5.0) < 0.02
