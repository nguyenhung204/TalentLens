"""Async voiceprint integrity audit (ECAPA-TDNN ONNX or spectral fallback).

Runs only after session.completed — never on the live STT/TTS critical path.

Supports two ONNX model flavours:
  - WeSpeaker ECAPA (feats [B,T,80] log-mel → embs [B,192])
  - Legacy raw-PCM models (audio_signal [1,T] → embedding [1,D])

The flavour is auto-detected from the first input's shape/name.
"""

from __future__ import annotations

# Voice decoding and comparison belong to the integrity domain.

import logging
import os
from pathlib import Path
from typing import Any

import numpy as np

from ..object_storage import (
    download_minio_object as download_minio_object,
    parse_s3_path as parse_s3_path,
)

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
        # The greeting is the *preferred* reference, but assembled answers are
        # browser WebM fragments that are sometimes headerless or truncated
        # (undecodable). Rather than failing the whole audit when the chosen
        # baseline won't decode, fall back to the first later turn that yields
        # >=1s of audio and use it as the voice-consistency reference.
        candidates: list[str | Path] = [baseline_wav_path, *turn_wav_paths]
        base_vec: np.ndarray | None = None
        reference_index: int | None = None
        load_errors: list[str] = []

        for idx, cand in enumerate(candidates):
            try:
                audio = load_pcm_16k_mono(cand)
            except AudioDecodeError as exc:
                load_errors.append(str(exc))
                logger.warning("[Voice Audit] Undecodable reference candidate: %s", exc)
                continue
            except Exception as exc:  # noqa: BLE001 — unexpected loader failure
                load_errors.append(str(exc))
                logger.error("[Voice Audit] Unexpected error loading %s: %s", cand, exc)
                continue
            if audio.size < TARGET_SR:  # <1s — not a usable reference
                continue
            base_vec = self._extract_embedding(audio)
            reference_index = idx
            break

        if base_vec is None or reference_index is None:
            # No file yielded >=1s of decodable audio. Neutral skip — the trust
            # score treats any non-COMPLETED voice status as 1.0, so this does
            # not penalise the candidate for an assembler/codec artifact.
            logger.warning(
                "[Voice Audit] No decodable >=1s reference among %d file(s): %s",
                len(candidates),
                "; ".join(load_errors[:3]) or "all_too_short",
            )
            return {
                "status": "SKIPPED_NO_VALID_BASELINE",
                **self._voice_meta(),
                "overall_consistency_score": 1.0,
                "total_turns": len(candidates),
                "error": "; ".join(load_errors[:3]) or "no_audio_ge_1s",
            }

        # Compare every other candidate against the chosen reference.
        comparison_paths = [
            cand for idx, cand in enumerate(candidates) if idx != reference_index
        ]

        turn_results: list[dict[str, Any]] = []
        mismatch_count = 0

        for q_id, wav_path in enumerate(comparison_paths):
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

        result = {
            "status": "COMPLETED",
            **self._voice_meta(),
            "overall_consistency_score": overall_score,
            "mismatched_turns_count": mismatch_count,
            "total_turns": len(comparison_paths),
            "details": turn_results,
            "integrity_tag": tag,
            "similarity_threshold": self._threshold,
        }
        if reference_index != 0:
            # Greeting baseline was undecodable/too short; a later turn stood in.
            result["baseline_substituted"] = True
        return result


# Compatibility re-exports; worker code imports these from ``audit.object_storage``.
