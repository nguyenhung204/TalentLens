"""Server-side clipping detection and soft de-clip for assembled answer audio.

The live STT pipeline assembles decoded PCM16 (mono, 16 kHz) into a headerless
temp file. A hot mic / over-eager browser AGC can drive that signal into hard
clipping (samples pinned at the int16 rails), which destroys formants and makes
Whisper hallucinate fluent-but-wrong text.

This module:
  * measures how much of the signal is rail-pinned (clip fraction),
  * softly reconstructs clipped runs via linear interpolation (reduces the
    square-wave edges that Whisper chokes on),
  * peak-normalizes to a safe headroom, and
  * writes a proper RIFF WAV so the offline re-transcribe path (which uses
    ``ffmpeg -i`` auto-detect) can read it.

Nothing here can recover words already lost to hardware clipping — the real fix
is the frontend limiter + a candidate warning — but this makes the offline
decode as clean as possible and surfaces a low-confidence flag for reports.
"""

from __future__ import annotations

import logging
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16_000
INT16_PEAK = 32767.0
# Samples whose magnitude is within this of the rail count as clipped.
CLIP_INT16_MARGIN = 4
# Fraction of clipped samples at/above which we flag the utterance as clipped.
CLIP_FRACTION_FLAG = 0.02
# RMS at/above which we flag the utterance as over-hot even without hard
# rail-pinning. Conversational speech sits near -20..-15 dBFS RMS; a brick-wall
# limited / over-driven mic pushes it toward -6 dBFS (~0.5), which flattens the
# dynamics Whisper relies on and triggers repetition loops.
HOT_RMS_FLAG = 0.5  # ~-6 dBFS
# Target peak after normalization (~-3 dBFS) to leave encoder/decoder headroom.
NORMALIZE_TARGET_PEAK = 0.7079458  # 10 ** (-3 / 20)


@dataclass
class ClipStats:
    """Summary of clipping analysis for one assembled answer."""

    clip_fraction: float
    peak: float
    rms: float
    clipped: bool
    hot: bool = False

    @property
    def peak_dbfs(self) -> float:
        return 20.0 * np.log10(self.peak) if self.peak > 0 else -120.0

    @property
    def rms_dbfs(self) -> float:
        return 20.0 * np.log10(self.rms) if self.rms > 0 else -120.0

    @property
    def degraded(self) -> bool:
        """True when the signal is hard-clipped OR abnormally hot for speech."""
        return self.clipped or self.hot


def read_pcm16(path: Path) -> np.ndarray:
    """Read int16 samples from a RIFF WAV or a headerless raw PCM16 file.

    The assembler writes headerless raw PCM; older/proper WAVs are also handled.
    """
    data = Path(path).read_bytes()
    if len(data) >= 12 and data[0:4] == b"RIFF" and data[8:12] == b"WAVE":
        with wave.open(str(path), "rb") as wf:
            frames = wf.readframes(wf.getnframes())
            channels = wf.getnchannels()
        samples = np.frombuffer(frames, dtype="<i2").astype(np.int16)
        if channels > 1:
            usable = (len(samples) // channels) * channels
            samples = samples[:usable].reshape(-1, channels).mean(axis=1)
            samples = samples.astype(np.int16)
        return samples
    # Headerless raw PCM16 LE mono.
    usable = (len(data) // 2) * 2
    return np.frombuffer(data[:usable], dtype="<i2").astype(np.int16)


def measure_clipping(
    samples: np.ndarray,
    *,
    margin: int = CLIP_INT16_MARGIN,
    flag_fraction: float = CLIP_FRACTION_FLAG,
    hot_rms: float = HOT_RMS_FLAG,
) -> ClipStats:
    """Compute clip fraction, peak and RMS (normalized 0–1) for int16 samples."""
    if samples.size == 0:
        return ClipStats(
            clip_fraction=0.0, peak=0.0, rms=0.0, clipped=False, hot=False
        )
    absvals = np.abs(samples.astype(np.int32))
    clip_level = 32767 - margin
    clip_fraction = float(np.count_nonzero(absvals >= clip_level) / samples.size)
    peak = float(absvals.max() / INT16_PEAK)
    rms = float(np.sqrt(np.mean((samples.astype(np.float64) / INT16_PEAK) ** 2)))
    return ClipStats(
        clip_fraction=clip_fraction,
        peak=peak,
        rms=rms,
        clipped=clip_fraction >= flag_fraction,
        hot=rms >= hot_rms,
    )


def soft_declip(samples: np.ndarray, *, margin: int = CLIP_INT16_MARGIN) -> np.ndarray:
    """Linearly interpolate across rail-pinned runs to soften clipped flat-tops.

    Returns float32 in [-1, 1]. Runs touching the file edges are left as-is
    (no anchor to interpolate toward).
    """
    if samples.size == 0:
        return samples.astype(np.float32)
    x = samples.astype(np.float32) / INT16_PEAK
    clip_level = (32767 - margin) / INT16_PEAK
    clipped_mask = np.abs(x) >= clip_level
    if not clipped_mask.any():
        return x

    n = x.size
    i = 0
    while i < n:
        if not clipped_mask[i]:
            i += 1
            continue
        j = i
        while j < n and clipped_mask[j]:
            j += 1
        # [i, j) is a clipped run; interpolate between the good neighbours.
        left = i - 1
        right = j
        if left >= 0 and right < n:
            span = right - left
            ramp = np.arange(1, j - i + 1, dtype=np.float32) / float(span)
            x[i:j] = x[left] + (x[right] - x[left]) * ramp
        i = j
    return x


def _to_int16(x: np.ndarray) -> np.ndarray:
    clipped = np.clip(x, -1.0, 1.0)
    return np.round(clipped * INT16_PEAK).astype("<i2")


def write_wav16k_mono(path: Path, samples_i16: np.ndarray) -> None:
    """Write int16 mono samples to a proper RIFF WAV at 16 kHz."""
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(np.asarray(samples_i16, dtype="<i2").tobytes())


def prepare_for_offline(src: Path, dest: Path) -> ClipStats:
    """Clean up assembled PCM for offline STT and write a proper WAV to ``dest``.

    Always wraps the (possibly headerless) source into a RIFF WAV so the offline
    ffmpeg path can read it. When clipping is detected, softly reconstructs the
    clipped runs and peak-normalizes to safe headroom. Returns the clip stats
    measured on the ORIGINAL signal (for logging / low-confidence flagging).
    """
    samples = read_pcm16(Path(src))
    stats = measure_clipping(samples)

    if stats.clipped:
        x = soft_declip(samples)
    else:
        x = samples.astype(np.float32) / INT16_PEAK
    # Over-hot (brick-wall) audio has no rail-pinning to reconstruct, but
    # dragging its peak down to the -3 dBFS headroom target still gives Whisper
    # a cleaner level to decode and matches the de-clipped path's loudness.

    peak = float(np.abs(x).max()) if x.size else 0.0
    if peak > 0:
        x = x * (NORMALIZE_TARGET_PEAK / peak)

    write_wav16k_mono(Path(dest), _to_int16(x))
    return stats
