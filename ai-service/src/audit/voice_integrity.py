"""Async voiceprint integrity audit (ECAPA-TDNN ONNX or spectral fallback).

Runs only after session.completed — never on the live STT/TTS critical path.

Supports two ONNX model flavours:
  - WeSpeaker ECAPA (feats [B,T,80] log-mel → embs [B,192])
  - Legacy raw-PCM models (audio_signal [1,T] → embedding [1,D])

The flavour is auto-detected from the first input's shape/name.
"""

from __future__ import annotations

import logging
import os
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

logger = logging.getLogger("integrity.voice_audit")

DEFAULT_SIM_THRESHOLD = 0.72
TARGET_SR = 16_000


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


# ---------------------------------------------------------------------------
# Log-mel filterbank (80-dim, 25ms frame, 10ms shift) — no dependencies beyond
# numpy.  Matches the WeSpeaker ECAPA training config exactly.
# ---------------------------------------------------------------------------

def _log_mel_fbank(
    audio_pcm_16k: np.ndarray,
    *,
    num_mel_bins: int = 80,
    frame_length_ms: float = 25.0,
    frame_shift_ms: float = 10.0,
    sample_rate: int = 16_000,
    dither: float = 0.0,  # disabled for inference
) -> np.ndarray:
    """Return float32 [T, num_mel_bins] log-mel filterbank.

    Pure-numpy implementation compatible with WeSpeaker / Kaldi convention.
    """
    audio = np.asarray(audio_pcm_16k, dtype=np.float64)
    if audio.size == 0:
        return np.zeros((0, num_mel_bins), dtype=np.float32)

    # Pre-emphasis
    pre = np.append(audio[0], audio[1:] - 0.97 * audio[:-1])

    frame_len = int(sample_rate * frame_length_ms / 1000.0)
    frame_shift = int(sample_rate * frame_shift_ms / 1000.0)
    # Pad so last frame is complete
    num_frames = 1 + max(0, (len(pre) - frame_len) // frame_shift)
    padded_len = frame_len + (num_frames - 1) * frame_shift
    pre = np.pad(pre, (0, max(0, padded_len - len(pre))))

    # Frame + window
    idx = (
        np.arange(frame_len)[None, :]
        + np.arange(num_frames)[:, None] * frame_shift
    )
    frames = pre[idx] * np.hamming(frame_len)[None, :]

    # Power spectrum (one-sided)
    n_fft = 1
    while n_fft < frame_len:
        n_fft <<= 1
    mag = np.abs(np.fft.rfft(frames, n=n_fft)) ** 2  # [T, n_fft//2+1]

    # Mel filterbank
    fmin, fmax = 20.0, sample_rate / 2.0

    def _hz_to_mel(hz: float) -> float:
        return 1127.0 * np.log1p(hz / 700.0)

    def _mel_to_hz(mel: float) -> float:
        return 700.0 * (np.exp(mel / 1127.0) - 1.0)

    mel_min = _hz_to_mel(fmin)
    mel_max = _hz_to_mel(fmax)
    mel_pts = np.linspace(mel_min, mel_max, num_mel_bins + 2)
    hz_pts = np.array([_mel_to_hz(m) for m in mel_pts])
    bin_pts = np.floor((n_fft + 1) * hz_pts / sample_rate).astype(int)

    n_spec = n_fft // 2 + 1
    fbank = np.zeros((num_mel_bins, n_spec), dtype=np.float64)
    for m in range(1, num_mel_bins + 1):
        lo, cen, hi = bin_pts[m - 1], bin_pts[m], bin_pts[m + 1]
        for k in range(lo, cen):
            if 0 <= k < n_spec:
                fbank[m - 1, k] = (k - lo) / max(cen - lo, 1)
        for k in range(cen, hi):
            if 0 <= k < n_spec:
                fbank[m - 1, k] = (hi - k) / max(hi - cen, 1)

    features = mag @ fbank.T  # [T, num_mel_bins]
    features = np.where(features < 1e-10, 1e-10, features)
    features = np.log(features).astype(np.float32)
    return features


def default_ecapa_model_path() -> Path:
    override = os.environ.get("ECAPA_ONNX_PATH", "").strip()
    if override:
        return Path(override)
    root = os.environ.get("ECAPA_MODEL_DIR", "").strip()
    if root:
        return Path(root) / "ecapa-tdnn.onnx"
    return Path("data/ecapa-onnx/ecapa-tdnn.onnx")


def load_pcm_16k_mono(path: str | Path) -> np.ndarray:
    """Decode audio to mono float32 @ 16 kHz (WAV via stdlib; else PyAV)."""
    path = Path(path)
    # Fast path for PCM WAV (tests + simple assemblies).
    try:
        import wave

        with wave.open(str(path), "rb") as wf:
            sr = wf.getframerate()
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            raw = wf.readframes(wf.getnframes())
        if sampwidth == 2:
            audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        elif sampwidth == 4:
            audio = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
        else:
            raise ValueError(f"unsupported sampwidth={sampwidth}")
        if channels > 1:
            audio = audio.reshape(-1, channels).mean(axis=1)
        if sr != TARGET_SR and audio.size > 0:
            # Linear resample without SciPy.
            duration = audio.size / float(sr)
            target_n = max(1, int(duration * TARGET_SR))
            x_old = np.linspace(0.0, 1.0, num=audio.size, endpoint=False)
            x_new = np.linspace(0.0, 1.0, num=target_n, endpoint=False)
            audio = np.interp(x_new, x_old, audio).astype(np.float32)
        return audio.astype(np.float32)
    except Exception:
        pass

    import av  # type: ignore[import-untyped]

    samples: list[np.ndarray] = []
    with av.open(str(path)) as container:
        stream = next((s for s in container.streams if s.type == "audio"), None)
        if stream is None:
            raise ValueError(f"No audio stream in {path}")
        resampler = av.audio.resampler.AudioResampler(
            format="flt",
            layout="mono",
            rate=TARGET_SR,
        )
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                arr = out.to_ndarray()
                if arr.ndim > 1:
                    arr = arr.reshape(-1)
                samples.append(np.asarray(arr, dtype=np.float32))
        try:
            for out in resampler.resample(None):
                arr = out.to_ndarray()
                if arr.ndim > 1:
                    arr = arr.reshape(-1)
                samples.append(np.asarray(arr, dtype=np.float32))
        except Exception:  # noqa: BLE001 — older PyAV may not flush this way
            pass
    if not samples:
        return np.zeros(0, dtype=np.float32)
    audio = np.concatenate(samples)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 1.0:
        audio = audio / peak
    return audio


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


class VoiceprintAuditor:
    """Compare greeting baseline voiceprint against later turn WAVs."""

    def __init__(
        self,
        ecapa_model_path: str | Path | None = None,
        *,
        similarity_threshold: float | None = None,
    ) -> None:
        self._threshold = (
            float(similarity_threshold)
            if similarity_threshold is not None
            else _env_float("VOICE_SIMILARITY_THRESHOLD", DEFAULT_SIM_THRESHOLD)
        )
        path = Path(ecapa_model_path) if ecapa_model_path else default_ecapa_model_path()
        self._session = None
        self._input_name = "audio_signal"
        self._use_fbank = False   # True → WeSpeaker fbank input; False → raw PCM
        self.embedder = "spectral_fallback"
        self.has_onnx_model = False

        if path.is_file():
            try:
                import onnxruntime as ort

                opts = ort.SessionOptions()
                opts.intra_op_num_threads = 1
                opts.inter_op_num_threads = 1
                opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                self._session = ort.InferenceSession(
                    str(path),
                    sess_options=opts,
                    providers=["CPUExecutionProvider"],
                )
                inputs = self._session.get_inputs()
                if inputs:
                    inp = inputs[0]
                    self._input_name = inp.name
                    # WeSpeaker models: input name "feats", shape [B, T, 80]
                    shape = inp.shape or []
                    is_fbank = (
                        inp.name == "feats"
                        or (len(shape) == 3 and shape[-1] == 80)
                    )
                    self._use_fbank = bool(is_fbank)
                self.embedder = "ecapa_onnx"
                self.has_onnx_model = True
                logger.info(
                    "VoiceprintAuditor loaded ECAPA ONNX from %s "
                    "(input=%s use_fbank=%s)",
                    path,
                    self._input_name,
                    self._use_fbank,
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "Failed to load ECAPA ONNX (%s); using spectral fallback: %s",
                    path,
                    exc,
                )
                self._session = None
                self.embedder = "spectral_fallback"
                self.has_onnx_model = False
        else:
            logger.info(
                "ECAPA model not found at %s — using spectral fallback embeddings",
                path,
            )

    @property
    def embedder_type(self) -> str:
        return "ECAPA-TDNN_ONNX" if self.has_onnx_model else "SPECTRAL_FFT_FALLBACK"

    @property
    def disclaimer(self) -> str | None:
        if self.has_onnx_model:
            return None
        return (
            "Acoustic estimation only. Non-biometric verification due to "
            "missing ONNX runtime."
        )

    def _voice_meta(self) -> dict[str, Any]:
        return {
            "embedder": self.embedder,
            "embedder_type": self.embedder_type,
            "disclaimer": self.disclaimer,
        }

    def _extract_embedding(self, audio_pcm_16k: np.ndarray) -> np.ndarray:
        if audio_pcm_16k.size == 0:
            return np.zeros(192, dtype=np.float32)
        if self._session is None:
            return spectral_embedding(audio_pcm_16k)

        if self._use_fbank:
            # WeSpeaker ECAPA: input feats [B, T, 80]
            feats = _log_mel_fbank(audio_pcm_16k)   # [T, 80]
            if feats.shape[0] == 0:
                return np.zeros(192, dtype=np.float32)
            input_tensor = feats[np.newaxis, :, :]   # [1, T, 80]
            outputs = self._session.run(None, {self._input_name: input_tensor})
            embedding = np.asarray(outputs[0][0], dtype=np.float32).reshape(-1)
        else:
            # Legacy raw-PCM models: input audio_signal [1, T]
            input_tensor = audio_pcm_16k[np.newaxis, :].astype(np.float32)
            outputs = self._session.run(None, {self._input_name: input_tensor})
            embedding = np.asarray(outputs[0][0], dtype=np.float32).reshape(-1)

        norm = float(np.linalg.norm(embedding)) or 1.0
        return embedding / norm

    def verify_session_integrity(
        self,
        baseline_wav_path: str | Path,
        turn_wav_paths: list[str | Path],
    ) -> dict[str, Any]:
        try:
            base_audio = load_pcm_16k_mono(baseline_wav_path)
            if base_audio.size < TARGET_SR:  # <1s
                return {
                    "status": "ERROR_LOADING_BASELINE",
                    **self._voice_meta(),
                    "error": "baseline_too_short",
                }
            base_vec = self._extract_embedding(base_audio)
        except Exception as exc:  # noqa: BLE001
            logger.error("[Voice Audit] Failed to load baseline WAV: %s", exc)
            return {
                "status": "ERROR_LOADING_BASELINE",
                **self._voice_meta(),
                "error": str(exc),
            }

        turn_results: list[dict[str, Any]] = []
        mismatch_count = 0

        for q_id, wav_path in enumerate(turn_wav_paths):
            try:
                turn_audio = load_pcm_16k_mono(wav_path)
                if turn_audio.size < TARGET_SR // 2:
                    turn_results.append(
                        {
                            "turn": q_id,
                            "similarity": None,
                            "mismatch": False,
                            "skipped": "too_short",
                        }
                    )
                    continue
                turn_vec = self._extract_embedding(turn_audio)
                sim = float(np.dot(base_vec, turn_vec))
                is_mismatch = sim < self._threshold
                if is_mismatch:
                    mismatch_count += 1
                    logger.warning(
                        "[Voice Audit] Mismatch on turn %s! Cosine Sim=%.3f",
                        q_id,
                        sim,
                    )
                turn_results.append(
                    {
                        "turn": q_id,
                        "similarity": round(sim, 3),
                        "mismatch": is_mismatch,
                    }
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("[Voice Audit] Skipping turn %s: %s", q_id, exc)
                turn_results.append(
                    {
                        "turn": q_id,
                        "similarity": None,
                        "mismatch": False,
                        "skipped": str(exc),
                    }
                )

        compared = [r for r in turn_results if r.get("similarity") is not None]
        overall_score = round(
            1.0 - (mismatch_count / max(len(compared), 1)),
            2,
        )
        if mismatch_count >= 2:
            tag = "RED"
        elif mismatch_count == 1:
            tag = "YELLOW"
        else:
            tag = "GREEN"

        return {
            "status": "COMPLETED",
            **self._voice_meta(),
            "overall_consistency_score": overall_score,
            "mismatched_turns_count": mismatch_count,
            "details": turn_results,
            "integrity_tag": tag,
            "similarity_threshold": self._threshold,
        }


def download_minio_object(
    minio_client: Any,
    bucket: str,
    object_key: str,
    dest_path: str | Path,
) -> Path:
    dest = Path(dest_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    minio_client.fget_object(bucket, object_key, str(dest))
    return dest


def parse_s3_path(minio_path: str, default_bucket: str) -> tuple[str, str]:
    """Return (bucket, object_key) from s3://bucket/key or bare key."""
    raw = (minio_path or "").strip()
    if raw.startswith("s3://"):
        without = raw[len("s3://") :]
        bucket, _, key = without.partition("/")
        return bucket or default_bucket, key
    return default_bucket, raw.lstrip("/")
