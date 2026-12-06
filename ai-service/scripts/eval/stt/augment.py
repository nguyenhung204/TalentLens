"""Deterministic audio synthesis / augmentation for the live-STT bench.

Everything is seeded (zlib.crc32 of the clip id) so reruns feed bit-identical
audio. Audio is mono float32 in [-1, 1] at 16 kHz inside this module; the
runner converts to int16 PCM at the edge. numpy is imported lazily so the
metric/report code still imports on a host without it.
"""

from __future__ import annotations

import zlib
from typing import Any

SR = 16_000


def _np() -> Any:
    import numpy as np  # type: ignore[import-untyped]

    return np


def rng_for(key: str) -> Any:
    return _np().random.default_rng(zlib.crc32(key.encode("utf-8")))


def dbfs_to_rms(dbfs: float) -> float:
    """RMS amplitude (full-scale = 1.0) for a level in dBFS."""
    return float(10.0 ** (dbfs / 20.0))


def rms(x: Any) -> float:
    np = _np()
    return float(np.sqrt(np.mean(np.square(x.astype("float64"))))) if x.size else 0.0


def scale_to_rms(x: Any, target_rms: float) -> Any:
    cur = rms(x)
    return (x * (target_rms / cur)).astype("float32") if cur > 0 else x.astype("float32")


def white_noise(seconds: float, dbfs: float, key: str) -> Any:
    np = _np()
    r = rng_for(key)
    return scale_to_rms(r.standard_normal(int(seconds * SR)).astype("float32"), dbfs_to_rms(dbfs))


def pink_noise(seconds: float, dbfs: float, key: str) -> Any:
    """1/f noise via FFT shaping, scaled to ``dbfs`` RMS."""
    np = _np()
    n = max(2, int(seconds * SR))
    r = rng_for(key)
    spec = np.fft.rfft(r.standard_normal(n))
    f = np.fft.rfftfreq(n, 1.0 / SR)
    f[0] = f[1]
    spec = spec / np.sqrt(f)
    x = np.fft.irfft(spec, n).astype("float32")
    return scale_to_rms(x, dbfs_to_rms(dbfs))


def _bandpass(x: Any, lo: float, hi: float) -> Any:
    np = _np()
    spec = np.fft.rfft(x)
    f = np.fft.rfftfreq(x.size, 1.0 / SR)
    spec[(f < lo) | (f > hi)] = 0
    return np.fft.irfft(spec, x.size).astype("float32")


def hum(seconds: float, dbfs: float, key: str) -> Any:
    np = _np()
    t = np.arange(int(seconds * SR)) / SR
    x = sum(np.sin(2 * np.pi * 50 * k * t) / k for k in (1, 2, 3, 4)).astype("float32")
    return scale_to_rms(x, dbfs_to_rms(dbfs))


def keyboard_clicks(seconds: float, key: str) -> Any:
    """Sparse short filtered-noise bursts (~12 ms) over a very quiet floor."""
    np = _np()
    r = rng_for(key)
    n = int(seconds * SR)
    x = pink_noise(seconds, -60.0, key + ":floor")
    t = 0.4
    while t < seconds - 0.2:
        start = int(t * SR)
        burst = r.standard_normal(int(0.012 * SR)).astype("float32")
        burst = _bandpass(np.pad(burst, (0, 64)), 1500, 6000)[: int(0.012 * SR)]
        env = np.exp(-np.arange(burst.size) / (0.003 * SR)).astype("float32")
        burst = burst * env
        burst = burst / (np.max(np.abs(burst)) + 1e-9) * dbfs_to_rms(-22.0)
        end = min(n, start + burst.size)
        x[start:end] += burst[: end - start]
        t += float(r.uniform(0.12, 0.7))
    return x


def chair_scrape(seconds: float, key: str) -> Any:
    """One 0.4 s filtered noise burst at -15 dBFS on pink -45 dBFS."""
    np = _np()
    r = rng_for(key)
    x = pink_noise(seconds, -45.0, key + ":floor")
    n = int(0.4 * SR)
    burst = _bandpass(r.standard_normal(n).astype("float32"), 200, 3500)
    env = np.hanning(n).astype("float32")
    burst = scale_to_rms(burst * env, dbfs_to_rms(-15.0))
    start = int(0.4 * seconds * SR)
    x[start : start + n] += burst
    return x


def breathing(seconds: float, key: str) -> Any:
    """Low-band noise gated on/off (~1.6 s cycle), about -35 dBFS when open."""
    np = _np()
    r = rng_for(key)
    n = int(seconds * SR)
    base = _bandpass(r.standard_normal(n).astype("float32"), 80, 900)
    base = scale_to_rms(base, dbfs_to_rms(-35.0))
    t = np.arange(n) / SR
    env = (0.5 - 0.5 * np.cos(2 * np.pi * t / 1.6)).astype("float32") ** 2
    floor = pink_noise(seconds, -62.0, key + ":floor")
    return (base * env + floor).astype("float32")


def silence(seconds: float) -> Any:
    return _np().zeros(int(seconds * SR), dtype="float32")


# Fixed plan so the non-speech tier is >= 180 s, deterministic and uncommitted.
NONSPEECH_PLAN: tuple[tuple[str, float], ...] = (
    ("ns_silence", 20.0),
    ("ns_white_m50", 20.0),
    ("ns_pink_m40", 30.0),
    ("ns_pink_m35", 30.0),
    ("ns_hum_m40", 20.0),
    ("ns_keyboard", 20.0),
    ("ns_chair", 20.0),
    ("ns_breath", 20.0),
)
NONSPEECH_TOTAL_SECONDS = sum(s for _, s in NONSPEECH_PLAN)


def make_nonspeech(name: str) -> Any:
    seconds = dict(NONSPEECH_PLAN)[name]
    if name == "ns_silence":
        return silence(seconds)
    if name == "ns_white_m50":
        return white_noise(seconds, -50.0, name)
    if name == "ns_pink_m40":
        return pink_noise(seconds, -40.0, name)
    if name == "ns_pink_m35":
        return pink_noise(seconds, -35.0, name)
    if name == "ns_hum_m40":
        return hum(seconds, -40.0, name)
    if name == "ns_keyboard":
        return keyboard_clicks(seconds, name)
    if name == "ns_chair":
        return chair_scrape(seconds, name)
    if name == "ns_breath":
        return breathing(seconds, name)
    raise KeyError(name)


def speech_rms(x: Any, frame: float = 0.02, floor_rms: float = 0.004) -> float:
    """RMS over the frames that carry speech (above ``floor_rms``)."""
    np = _np()
    n = int(frame * SR)
    k = x.size // n
    if k == 0:
        return rms(x)
    frames = x[: k * n].reshape(k, n).astype("float64")
    fr = np.sqrt(np.mean(frames * frames, axis=1))
    sel = frames[fr > floor_rms]
    return float(np.sqrt(np.mean(sel * sel))) if sel.size else rms(x)


def add_noisy(x: Any, clip_id: str, snr_db: float = 15.0) -> Any:
    """Pink noise at ``snr_db`` below the speech RMS, across the whole clip."""
    noise = pink_noise(x.size / SR, -40.0, clip_id + ":noisy")[: x.size]
    noise = scale_to_rms(noise, speech_rms(x) / (10.0 ** (snr_db / 20.0)))
    return _np().clip(x + noise, -1.0, 1.0).astype("float32")


def add_lowgain(x: Any, gain_db: float = -12.0) -> Any:
    return (x * (10.0 ** (gain_db / 20.0))).astype("float32")


def add_tail(x: Any, clip_id: str, seconds: float = 5.0, dbfs: float = -40.0) -> Any:
    tail = pink_noise(seconds, dbfs, clip_id + ":tail")
    return _np().concatenate([x, tail]).astype("float32")


def to_pcm16(x: Any) -> bytes:
    np = _np()
    return (np.clip(x, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
