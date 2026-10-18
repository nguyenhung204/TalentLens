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

from .audio_io import (  # noqa: F401 — re-exported for existing importers
    AudioDecodeError,
    TARGET_SR,
    _load_via_pyav,
    _log_mel_fbank,
    _resample_linear,
    _try_load_wav,
    is_noise_like,
    load_pcm_16k_mono,
    spectral_embedding,
    wespeaker_features,
)

logger = logging.getLogger("integrity.voice_audit")

# Cosine threshold for WeSpeaker ECAPA embeddings of whole answers (with CMN).
# Measured on fixtures/audio: same voice across files 0.65-0.88, same file
# halves 0.72-0.88; different voices 0.02-0.12. 0.40 sits in the gap with
# slack for real microphones/rooms (lower same-speaker scores than TTS).
DEFAULT_SIM_THRESHOLD = 0.40


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def default_ecapa_model_path() -> Path:
    override = os.environ.get("ECAPA_ONNX_PATH", "").strip()
    if override:
        return Path(override)
    root = os.environ.get("ECAPA_MODEL_DIR", "").strip()
    if root:
        return Path(root) / "ecapa-tdnn.onnx"
    return Path("data/ecapa-onnx/ecapa-tdnn.onnx")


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
            # WeSpeaker ECAPA: input feats [B, T, 80] = Kaldi fbank minus the
            # per-utterance mean (CMN). Without CMN different speakers score
            # ~0.9 and the voice check never fires.
            feats = wespeaker_features(audio_pcm_16k)   # [T, 80]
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

    def embed(self, audio_pcm_16k: np.ndarray) -> np.ndarray:
        """Public L2-normalised embedding (used by the second-voice scan)."""
        return self._extract_embedding(audio_pcm_16k)

    def _load_usable(self, path: str | Path) -> tuple[np.ndarray | None, str | None]:
        """Decode a turn; ``(audio, None)`` or ``(None, reason)`` when unusable."""
        try:
            audio = load_pcm_16k_mono(path)
        except AudioDecodeError as exc:
            logger.warning("[Voice Audit] Undecodable audio: %s", exc)
            return None, f"undecodable: {exc}"
        except Exception as exc:  # noqa: BLE001 — unexpected loader failure
            logger.error("[Voice Audit] Unexpected error loading %s: %s", path, exc)
            return None, str(exc)
        if is_noise_like(audio):
            # A mis-assembled container decoded as PCM: comparing noise with
            # noise yields ~0.999 similarity and a meaningless GREEN.
            return None, "noise_like"
        return audio, None

    def verify_session_integrity(
        self,
        baseline_wav_path: str | Path,
        turn_wav_paths: list[str | Path],
        *,
        question_index_by_path: dict[str, int] | None = None,
    ) -> dict[str, Any]:
        """Compare later turns with the reference voice.

        ``details[].turn`` is the real ``question_index`` when
        ``question_index_by_path`` maps the file paths; otherwise the position.
        Unusable audio never yields a score: the result is ``UNVERIFIED``.
        """
        qmap = {str(k): int(v) for k, v in (question_index_by_path or {}).items()}
        candidates: list[str | Path] = [baseline_wav_path, *turn_wav_paths]

        def turn_id(position: int, path: str | Path) -> int:
            return qmap.get(str(path), position)

        base_vec: np.ndarray | None = None
        reference_index: int | None = None
        load_errors: list[str] = []
        # The greeting is the preferred reference; fall back to the first later
        # turn with >=1 s of usable audio.
        for idx, cand in enumerate(candidates):
            audio, reason = self._load_usable(cand)
            if audio is None:
                load_errors.append(reason or "unusable")
                continue
            if audio.size < TARGET_SR:  # <1s — not a usable reference
                continue
            base_vec = self._extract_embedding(audio)
            reference_index = idx
            break

        if base_vec is None or reference_index is None:
            logger.warning(
                "[Voice Audit] No usable >=1s reference among %d file(s): %s",
                len(candidates),
                "; ".join(load_errors[:3]) or "all_too_short",
            )
            return {
                "status": "SKIPPED_NO_VALID_BASELINE",
                "verification": "UNVERIFIED",
                **self._voice_meta(),
                "total_turns": len(candidates),
                "error": "; ".join(load_errors[:3]) or "no_audio_ge_1s",
            }

        turn_results: list[dict[str, Any]] = []
        mismatch_count = 0
        for position, wav_path in enumerate(candidates):
            if position == reference_index:
                continue
            q_id = turn_id(position, wav_path)
            entry: dict[str, Any] = {
                "turn": q_id,
                "question_index": q_id,
                "similarity": None,
                "mismatch": False,
            }
            try:
                turn_audio, reason = self._load_usable(wav_path)
                if turn_audio is None:
                    turn_results.append({**entry, "skipped": reason})
                    continue
                if turn_audio.size < TARGET_SR // 2:
                    turn_results.append({**entry, "skipped": "too_short"})
                    continue
                sim = float(np.dot(base_vec, self._extract_embedding(turn_audio)))
                is_mismatch = sim < self._threshold
                if is_mismatch:
                    mismatch_count += 1
                    logger.warning(
                        "[Voice Audit] Mismatch on question %s! Cosine Sim=%.3f",
                        q_id,
                        sim,
                    )
                turn_results.append(
                    {**entry, "similarity": round(sim, 3), "mismatch": is_mismatch}
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("[Voice Audit] Skipping question %s: %s", q_id, exc)
                turn_results.append({**entry, "skipped": str(exc)})

        compared = [r for r in turn_results if r.get("similarity") is not None]
        reference_qi = turn_id(reference_index, candidates[reference_index])
        if not compared:
            return {
                "status": "SKIPPED_UNUSABLE_AUDIO",
                "verification": "UNVERIFIED",
                **self._voice_meta(),
                "total_turns": len(candidates) - 1,
                "details": turn_results,
                "reference_question_index": reference_qi,
            }
        overall_score = round(1.0 - (mismatch_count / len(compared)), 2)
        if mismatch_count >= 2:
            tag = "RED"
        elif mismatch_count == 1:
            tag = "YELLOW"
        else:
            tag = "GREEN"

        result = {
            "status": "COMPLETED",
            "verification": "VERIFIED",
            **self._voice_meta(),
            "overall_consistency_score": overall_score,
            "mismatched_turns_count": mismatch_count,
            "total_turns": len(candidates) - 1,
            "compared_turns": len(compared),
            "details": turn_results,
            "integrity_tag": tag,
            "similarity_threshold": self._threshold,
            "reference_question_index": reference_qi,
        }
        if reference_index != 0:
            # Greeting baseline was unusable/too short; a later turn stood in.
            result["baseline_substituted"] = True
        return result

