"""Audio decoding and acoustic features for the integrity audit.

Split from :mod:`audit.integrity.voice` (speaker comparison stays there).
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import numpy as np

logger = logging.getLogger("integrity.voice_audit")

TARGET_SR = 16_000


# ---------------------------------------------------------------------------
# Log-mel filterbank — numpy port of ``torchaudio.compliance.kaldi.fbank`` with
# the exact settings WeSpeaker uses to train/extract its ECAPA-TDNN models
# (``wespeaker/bin/infer_onnx.py``/``wespeaker.cli.speaker``):
#
#   kaldi.fbank(wav * (1 << 15), num_mel_bins=80, frame_length=25,
#               frame_shift=10, dither=0.0, sample_frequency=16000,
#               window_type="hamming", use_energy=False)
#   feats = feats - feats.mean(dim=0)          # per-utterance CMN
#
# Kaldi defaults apply otherwise: snip_edges, per-frame DC removal, per-frame
# pre-emphasis 0.97, FFT padded to a power of two, mel 20 Hz..Nyquist computed
# on the FFT-bin centre frequencies, power spectrum, log floor = float32 eps.
# Verified against kaldi-native-fbank (max abs diff < 1e-3).
# ---------------------------------------------------------------------------

_FBANK_EPS = float(np.finfo(np.float32).eps)
_MEL_BANK_CACHE: dict[tuple[int, int, int], np.ndarray] = {}


def _kaldi_mel(hz: np.ndarray | float) -> np.ndarray:
    return 1127.0 * np.log1p(np.asarray(hz, dtype=np.float64) / 700.0)


def _kaldi_mel_banks(num_bins: int, n_fft: int, sample_rate: int) -> np.ndarray:
    """[num_bins, n_fft//2 + 1] triangular weights (Nyquist column is 0)."""
    key = (num_bins, n_fft, sample_rate)
    cached = _MEL_BANK_CACHE.get(key)
    if cached is not None:
        return cached
    num_fft_bins = n_fft // 2
    mel_low = float(_kaldi_mel(20.0))
    mel_high = float(_kaldi_mel(sample_rate / 2.0))
    delta = (mel_high - mel_low) / (num_bins + 1)
    mel = _kaldi_mel(np.arange(num_fft_bins) * (sample_rate / n_fft))
    banks = np.zeros((num_bins, num_fft_bins + 1), dtype=np.float64)
    for b in range(num_bins):
        left = mel_low + b * delta
        center = left + delta
        right = center + delta
        up = (mel - left) / (center - left)
        down = (right - mel) / (right - center)
        w = np.where(mel <= center, up, down)
        w[(mel <= left) | (mel >= right)] = 0.0
        banks[b, :num_fft_bins] = w
    _MEL_BANK_CACHE[key] = banks
    return banks


def _log_mel_fbank(
    audio_pcm_16k: np.ndarray,
    *,
    num_mel_bins: int = 80,
    frame_length_ms: float = 25.0,
    frame_shift_ms: float = 10.0,
    sample_rate: int = 16_000,
    preemph: float = 0.97,
) -> np.ndarray:
    """Return float32 [T, num_mel_bins] Kaldi log-mel fbank (no CMN).

    ``audio_pcm_16k`` is float in [-1, 1]; it is scaled to the int16 range as
    WeSpeaker does. Dither is always 0 (deterministic inference).
    """
    audio = np.asarray(audio_pcm_16k, dtype=np.float64) * 32768.0
    frame_len = int(sample_rate * frame_length_ms / 1000.0)
    frame_shift = int(sample_rate * frame_shift_ms / 1000.0)
    if audio.size < frame_len:
        return np.zeros((0, num_mel_bins), dtype=np.float32)
    num_frames = 1 + (audio.size - frame_len) // frame_shift  # snip_edges

    idx = np.arange(frame_len)[None, :] + np.arange(num_frames)[:, None] * frame_shift
    frames = audio[idx]
    frames = frames - frames.mean(axis=1, keepdims=True)  # remove_dc_offset
    emph = frames.copy()
    emph[:, 1:] -= preemph * frames[:, :-1]
    emph[:, 0] -= preemph * frames[:, 0]
    n = np.arange(frame_len)
    window = 0.54 - 0.46 * np.cos(2.0 * np.pi * n / (frame_len - 1))  # hamming
    emph *= window[None, :]

    n_fft = 1
    while n_fft < frame_len:
        n_fft <<= 1
    power = np.abs(np.fft.rfft(emph, n=n_fft, axis=1)) ** 2  # [T, n_fft//2+1]
    mel = power @ _kaldi_mel_banks(num_mel_bins, n_fft, sample_rate).T
    return np.log(np.maximum(mel, _FBANK_EPS)).astype(np.float32)


def wespeaker_features(audio_pcm_16k: np.ndarray) -> np.ndarray:
    """WeSpeaker ECAPA input: Kaldi fbank + per-utterance mean normalisation.

    Without the CMN step every utterance carries the channel/loudness offset,
    and the embeddings of *different* speakers collapse to cosine ~0.9.
    """
    feats = _log_mel_fbank(audio_pcm_16k)
    if feats.shape[0] == 0:
        return feats
    return (feats - feats.mean(axis=0, keepdims=True)).astype(np.float32)


class AudioDecodeError(Exception):
    """Raised when an audio artifact cannot be decoded to PCM at all.

    Assembled answers are browser MediaRecorder output (WebM/Opus) stored in a
    file merely *named* ``.wav``. MediaRecorder timeslices are not independently
    decodable — the EBML/WebM header lives only in the first cluster — so an
    assembled turn can be a headerless or truncated fragment that FFmpeg rejects
    with AVERROR_INVALIDDATA. Callers should treat this as a skippable artifact
    rather than a fatal audit error.
    """


def _resample_linear(audio: np.ndarray, src_sr: int) -> np.ndarray:
    """Linear resample to TARGET_SR without SciPy."""
    if src_sr == TARGET_SR or audio.size == 0 or src_sr <= 0:
        return audio.astype(np.float32)
    duration = audio.size / float(src_sr)
    target_n = max(1, int(duration * TARGET_SR))
    x_old = np.linspace(0.0, 1.0, num=audio.size, endpoint=False)
    x_new = np.linspace(0.0, 1.0, num=target_n, endpoint=False)
    return np.interp(x_new, x_old, audio).astype(np.float32)


def _try_load_wav(path: Path) -> np.ndarray | None:
    """Fast path for a real RIFF PCM WAV. Returns None if not a readable WAV."""
    import wave

    try:
        with wave.open(str(path), "rb") as wf:
            sr = wf.getframerate()
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            raw = wf.readframes(wf.getnframes())
    except (wave.Error, EOFError, OSError):
        return None  # not a RIFF WAV — let the PyAV path try instead

    if sampwidth == 2:
        audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 4:
        audio = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        return None  # unusual PCM width — defer to PyAV
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    return _resample_linear(audio, sr)


def _load_via_pyav(path: Path) -> np.ndarray:
    """Decode any FFmpeg-supported container (WebM/Opus/OGG/MP4) via PyAV.

    Uses error-tolerant demux flags (mirroring ``pip_stitch._remux_input_flags``)
    so a corrupt WebM cluster edge from MediaRecorder timeslicing yields a
    partial decode instead of a hard failure. Raises :class:`AudioDecodeError`
    when the container cannot be opened or nothing can be decoded — e.g. a
    headerless fragment (the ``AVERROR_INVALIDDATA`` case).

    The integrity-worker image ships PyAV (bundled libav) but not the ffmpeg
    CLI, so decoding must go through PyAV rather than shelling out.
    """
    import av  # type: ignore[import-untyped]

    # Tolerate corrupt/headerless cluster edges and give the demuxer more bytes
    # to identify a header-light stream before giving up.
    open_options = {
        "err_detect": "ignore_err",
        "fflags": "+discardcorrupt+igndts+genpts",
        "analyzeduration": "10000000",
        "probesize": "10000000",
    }
    try:
        container = av.open(str(path), options=open_options)
    except Exception as exc:  # noqa: BLE001 — PyAV raises av.error.*/OSError
        raise AudioDecodeError(f"{path.name}: {exc}") from exc

    samples: list[np.ndarray] = []
    try:
        stream = next((s for s in container.streams if s.type == "audio"), None)
        if stream is None:
            raise AudioDecodeError(f"{path.name}: no audio stream")
        resampler = av.audio.resampler.AudioResampler(
            format="flt",
            layout="mono",
            rate=TARGET_SR,
        )

        def _emit(frame: Any) -> None:
            for out in resampler.resample(frame):
                arr = out.to_ndarray()
                if arr.ndim > 1:
                    arr = arr.reshape(-1)
                samples.append(np.asarray(arr, dtype=np.float32))

        try:
            for frame in container.decode(stream):
                _emit(frame)
            try:
                _emit(None)  # flush; older PyAV may not support this
            except Exception:  # noqa: BLE001
                pass
        except Exception as exc:  # noqa: BLE001 — salvage a partial decode
            if not samples:
                raise AudioDecodeError(f"{path.name}: {exc}") from exc
            logger.warning("[Voice Audit] Partial decode of %s: %s", path.name, exc)
    finally:
        container.close()

    if not samples:
        return np.zeros(0, dtype=np.float32)
    audio = np.concatenate(samples)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 1.0:
        audio = audio / peak
    return audio


def load_pcm_16k_mono(path: str | Path) -> np.ndarray:
    """Decode audio to mono float32 @ 16 kHz.

    Order: stdlib ``wave`` (real RIFF WAV — tests + normalized files) → PyAV
    (browser WebM/Opus containers). Empty or missing files return an empty
    array so callers treat them as "too short"; genuinely undecodable data
    raises :class:`AudioDecodeError`.
    """
    path = Path(path)
    try:
        if not path.is_file() or path.stat().st_size == 0:
            return np.zeros(0, dtype=np.float32)
    except OSError:
        return np.zeros(0, dtype=np.float32)

    audio = _try_load_wav(path)
    if audio is not None:
        return audio
    return _load_via_pyav(path)


def spectral_embedding(audio_pcm_16k: np.ndarray, dim: int = 192) -> np.ndarray:
    """Lightweight fallback embedding when ECAPA ONNX is unavailable."""
    if audio_pcm_16k.size == 0:
        return np.zeros(dim, dtype=np.float32)
    # Mean log-magnitude of overlapping FFT windows, projected to `dim`.
    win = 512
    hop = 256
    if audio_pcm_16k.size < win:
        padded = np.pad(audio_pcm_16k, (0, win - audio_pcm_16k.size))
    else:
        padded = audio_pcm_16k
    frames = []
    for start in range(0, max(1, padded.size - win + 1), hop):
        chunk = padded[start : start + win]
        if chunk.size < win:
            break
        windowed = chunk * np.hanning(win)
        mag = np.abs(np.fft.rfft(windowed))
        frames.append(np.log1p(mag))
    if not frames:
        return np.zeros(dim, dtype=np.float32)
    mean_spec = np.mean(np.stack(frames, axis=0), axis=0)
    if mean_spec.size >= dim:
        emb = mean_spec[:dim]
    else:
        emb = np.pad(mean_spec, (0, dim - mean_spec.size))
    norm = float(np.linalg.norm(emb)) or 1.0
    return (emb / norm).astype(np.float32)


# The pre-R4 assembler wrapped WebM/Opus bytes in a WAV header; decoded as
# PCM that is broadband noise (flat spectrum, ZCR ~0.5). Speech is far from
# flat and crosses zero much less often. Such audio must not be compared.
NOISE_FLATNESS_MIN = 0.5
NOISE_ZCR_MIN = 0.35


def spectral_flatness(audio_pcm_16k: np.ndarray, win: int = 512) -> float:
    """Mean spectral flatness (geometric/arithmetic mean of power), 0..1."""
    audio = np.asarray(audio_pcm_16k, dtype=np.float64)
    if audio.size < win:
        return 0.0
    hop = win
    n = 1 + (audio.size - win) // hop
    idx = np.arange(win)[None, :] + np.arange(n)[:, None] * hop
    frames = audio[idx] * np.hanning(win)[None, :]
    power = np.abs(np.fft.rfft(frames, axis=1)) ** 2 + 1e-12
    energy = power.mean(axis=1)
    keep = energy > (1e-8 + 1e-12)
    if not np.any(keep):
        return 0.0
    power = power[keep]
    flat = np.exp(np.mean(np.log(power), axis=1)) / np.mean(power, axis=1)
    return float(np.mean(flat))


def zero_crossing_rate(audio_pcm_16k: np.ndarray) -> float:
    audio = np.asarray(audio_pcm_16k, dtype=np.float64)
    if audio.size < 2:
        return 0.0
    return float(np.mean(np.abs(np.diff(np.signbit(audio).astype(np.int8)))))


def is_noise_like(audio_pcm_16k: np.ndarray) -> bool:
    """True for broadband noise (e.g. a container mis-decoded as PCM)."""
    if audio_pcm_16k.size < 512:
        return False
    return (
        spectral_flatness(audio_pcm_16k) >= NOISE_FLATNESS_MIN
        and zero_crossing_rate(audio_pcm_16k) >= NOISE_ZCR_MIN
    )
