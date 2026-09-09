"""Pure-ish DSP helpers for streamed speech synthesis.

Keeping waveform manipulation out of provider adapters makes the audio rules
testable without loading Piper or VieNeu models.
"""

from __future__ import annotations

import io
import wave

import numpy as np

from infrastructure.settings import cfg

DEFAULT_EDGE_FADE_MS = 4.0
DEFAULT_TARGET_PEAK = 0.88
MIN_UTTERANCE_GAIN = 1.0
MAX_UTTERANCE_GAIN = 4.0


def apply_edge_fade(
    samples: np.ndarray,
    sample_rate: int,
    fade_ms: float | None = None,
    *,
    lead: bool = True,
    trail: bool = True,
) -> np.ndarray:
    """Apply a short linear fade to selected utterance edges."""
    audio = np.asarray(samples, dtype=np.float32).reshape(-1)
    if fade_ms is None:
        fade_ms = cfg.getfloat("tts.vieneu.edge_fade_ms", DEFAULT_EDGE_FADE_MS)
    if not lead and not trail:
        return audio
    sample_count = int(sample_rate * max(fade_ms, 0.0) / 1000.0)
    if sample_count <= 0 or audio.size < 2 * sample_count:
        return audio
    output = audio.copy()
    ramp = np.linspace(0.0, 1.0, sample_count, dtype=np.float32)
    if lead:
        output[:sample_count] *= ramp
    if trail:
        output[-sample_count:] *= ramp[::-1]
    return output


def normalize_peak(audio: np.ndarray, target_peak: float | None = None) -> np.ndarray:
    """Raise quiet synthesis without reducing already-loud audio."""
    samples = np.asarray(audio, dtype=np.float32).reshape(-1)
    if target_peak is None:
        target_peak = cfg.getfloat("tts.vieneu.target_peak", DEFAULT_TARGET_PEAK)
    if samples.size == 0:
        return samples
    peak = float(np.max(np.abs(samples)))
    if peak < 1e-6 or peak >= target_peak:
        return samples
    return samples * (target_peak / peak)


class UtteranceGain:
    """Measure gain once, then keep it stable for every streamed pack."""

    __slots__ = ("_gain", "_target")

    def __init__(self, target_peak: float) -> None:
        self._target = float(target_peak)
        self._gain: float | None = None

    @property
    def resolved(self) -> bool:
        return self._gain is not None

    def gain_for(self, samples: np.ndarray) -> float:
        if self._gain is None:
            self._gain = self._measure(samples)
        return self._gain

    def _measure(self, samples: np.ndarray) -> float:
        peak = float(np.max(np.abs(samples))) if samples.size else 0.0
        if peak < 1e-6:
            return MIN_UTTERANCE_GAIN
        return float(
            np.clip(self._target / peak, MIN_UTTERANCE_GAIN, MAX_UTTERANCE_GAIN)
        )


def find_zero_crossing_cut(samples: np.ndarray, target: int, window: int) -> int:
    """Find a low-artifact pack boundary near ``target``."""
    audio = np.asarray(samples, dtype=np.float32).reshape(-1)
    size = int(audio.size)
    if size <= 1:
        return max(0, size)
    target = int(np.clip(target, 1, size))
    window = max(0, int(window))
    lower = max(1, target - window)
    upper = min(size, target + window + 1)
    if lower >= upper:
        return target
    current = audio[lower:upper]
    previous = audio[lower - 1 : upper - 1]
    indices = np.arange(lower, upper)
    crossings = (
        (previous == 0.0)
        | (current == 0.0)
        | ((previous < 0.0) != (current < 0.0))
    )
    if bool(crossings.any()):
        candidates = indices[crossings]
        return int(candidates[np.argmin(np.abs(candidates - target))])
    return int(indices[np.argmin(np.abs(current))])


def float32_to_wav_pcm16(
    audio_f32: np.ndarray,
    sample_rate: int,
    *,
    fade_lead: bool = False,
    fade_trail: bool = False,
    gain: float | None = None,
) -> bytes:
    """Encode mono float32 samples as a playable 16-bit PCM WAV."""
    raw = np.asarray(audio_f32, dtype=np.float32).reshape(-1)
    samples = raw * float(gain) if gain is not None else normalize_peak(raw)
    if fade_lead or fade_trail:
        samples = apply_edge_fade(
            samples,
            sample_rate,
            lead=fade_lead,
            trail=fade_trail,
        )
    if samples.size == 0:
        return b""
    audio_i16 = np.clip(samples * 32767.0, -32768, 32767).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(int(sample_rate))
        wav_file.writeframes(audio_i16.tobytes())
    return buffer.getvalue()
