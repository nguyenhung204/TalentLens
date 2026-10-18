"""Unit tests for VoiceprintAuditor (spectral fallback path)."""

from __future__ import annotations

import os
import sys
import wave
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import importlib.util

from audit.voice_integrity import (
    AudioDecodeError,
    VoiceprintAuditor,
    load_pcm_16k_mono,
    spectral_embedding,
)

_HAS_AV = importlib.util.find_spec("av") is not None


def _write_garbage(path: Path, size: int = 40_000) -> None:
    """A non-RIFF, non-container blob — stand-in for a headerless WebM fragment.

    Mirrors the real defect: an assembled answer stored as ``.wav`` whose bytes
    FFmpeg/PyAV reject with AVERROR_INVALIDDATA (errno 1094995529).
    """
    blob = np.random.default_rng(7).integers(0, 256, size=size, dtype=np.uint8)
    path.write_bytes(blob.tobytes())


def _write_sine_wav(path: Path, freq: float, seconds: float = 1.5, sr: int = 16000) -> None:
    t = np.arange(int(sr * seconds), dtype=np.float32) / sr
    audio = (0.3 * np.sin(2 * np.pi * freq * t)).astype(np.float32)
    pcm = (np.clip(audio, -1, 1) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


class TestSpectralEmbedding:
    def test_unit_norm(self):
        rng = np.random.default_rng(0)
        audio = rng.standard_normal(16000).astype(np.float32) * 0.1
        emb = spectral_embedding(audio)
        assert emb.shape == (192,)
        assert abs(float(np.linalg.norm(emb)) - 1.0) < 1e-5


class TestVoiceprintAuditor:
    def test_same_voice_high_similarity(self, tmp_path: Path):
        a = tmp_path / "base.wav"
        b = tmp_path / "turn.wav"
        _write_sine_wav(a, 220.0)
        _write_sine_wav(b, 220.0)
        auditor = VoiceprintAuditor(ecapa_model_path=tmp_path / "missing.onnx")
        result = auditor.verify_session_integrity(a, [b])
        assert result["status"] == "COMPLETED"
        assert result["details"][0]["similarity"] > 0.9
        assert result["integrity_tag"] == "GREEN"

    def test_different_timbre_lower_similarity(self, tmp_path: Path):
        a = tmp_path / "base.wav"
        b = tmp_path / "turn.wav"
        _write_sine_wav(a, 180.0)
        _write_sine_wav(b, 880.0)
        auditor = VoiceprintAuditor(ecapa_model_path=tmp_path / "missing.onnx")
        # Force a high threshold so mismatch is detectable with spectral fallback
        auditor._threshold = 0.99
        result = auditor.verify_session_integrity(a, [b])
        assert result["status"] == "COMPLETED"
        assert result["details"][0]["similarity"] < 0.99


class TestLoadPcm16kMono:
    def test_empty_file_returns_empty(self, tmp_path: Path):
        p = tmp_path / "empty.wav"
        p.write_bytes(b"")
        assert load_pcm_16k_mono(p).size == 0

    def test_missing_file_returns_empty(self, tmp_path: Path):
        assert load_pcm_16k_mono(tmp_path / "does-not-exist.wav").size == 0

    def test_real_pcm_wav_loads(self, tmp_path: Path):
        p = tmp_path / "ok.wav"
        _write_sine_wav(p, 220.0, seconds=1.2)
        audio = load_pcm_16k_mono(p)
        assert audio.size >= 16_000  # ~1.2s @ 16 kHz

    @pytest.mark.skipif(not _HAS_AV, reason="PyAV not installed")
    def test_headerless_fragment_raises_decode_error(self, tmp_path: Path):
        # Reproduces errno 1094995529: bytes that are neither RIFF nor a
        # recognisable container must raise a clean, catchable error.
        p = tmp_path / "q1.wav"
        _write_garbage(p)
        with pytest.raises(AudioDecodeError):
            load_pcm_16k_mono(p)


class TestBaselineResilience:
    """The audit must never hard-fail because one artifact won't decode."""

    def test_undecodable_baseline_falls_back_to_turn(self, tmp_path: Path):
        # Greeting baseline is a headerless fragment; later turns are real WAVs.
        base = tmp_path / "q0.wav"
        turn1 = tmp_path / "q1.wav"
        turn2 = tmp_path / "q2.wav"
        _write_garbage(base)
        _write_sine_wav(turn1, 220.0)
        _write_sine_wav(turn2, 220.0)
        auditor = VoiceprintAuditor(ecapa_model_path=tmp_path / "missing.onnx")
        result = auditor.verify_session_integrity(base, [turn1, turn2])
        # Completes using a decodable turn as the reference instead of crashing.
        assert result["status"] == "COMPLETED"
        assert result.get("baseline_substituted") is True

    def test_all_undecodable_skips_without_error(self, tmp_path: Path):
        base = tmp_path / "q0.wav"
        turn = tmp_path / "q1.wav"
        _write_garbage(base)
        _write_garbage(turn)
        auditor = VoiceprintAuditor(ecapa_model_path=tmp_path / "missing.onnx")
        result = auditor.verify_session_integrity(base, [turn])
        # Neutral skip, not the old ERROR_LOADING_BASELINE hard failure — and
        # never a fabricated perfect score (R4: unusable audio = UNVERIFIED).
        assert result["status"] == "SKIPPED_NO_VALID_BASELINE"
        assert result["verification"] == "UNVERIFIED"
        assert "overall_consistency_score" not in result

    def test_noise_wav_from_broken_assembler_is_unverified(self, tmp_path: Path):
        # Round-4 §0.1: WebM bytes wrapped as PCM decode to loud white noise;
        # noise-vs-noise used to score 0.999 and a meaningless GREEN.
        base = tmp_path / "q0.wav"
        turn = tmp_path / "q1.wav"
        for p, seed in ((base, 1), (turn, 2)):
            noise = np.random.default_rng(seed).integers(
                -18000, 18000, size=32000, dtype=np.int16
            )
            with wave.open(str(p), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(noise.tobytes())
        auditor = VoiceprintAuditor(ecapa_model_path=tmp_path / "missing.onnx")
        result = auditor.verify_session_integrity(base, [turn])
        assert result["verification"] == "UNVERIFIED"
        assert result["status"] != "COMPLETED"

    def test_details_turn_is_the_real_question_index(self, tmp_path: Path):
        base = tmp_path / "q0.wav"
        t3 = tmp_path / "q3.wav"
        t5 = tmp_path / "q5.wav"
        for p in (base, t3, t5):
            _write_sine_wav(p, 220.0)
        auditor = VoiceprintAuditor(ecapa_model_path=tmp_path / "missing.onnx")
        result = auditor.verify_session_integrity(
            base,
            [t3, t5],
            question_index_by_path={str(base): 0, str(t3): 3, str(t5): 5},
        )
        assert result["status"] == "COMPLETED"
        assert [d["turn"] for d in result["details"]] == [3, 5]
        assert result["reference_question_index"] == 0

    def test_never_returns_error_loading_baseline(self, tmp_path: Path):
        base = tmp_path / "q0.wav"
        _write_garbage(base)
        auditor = VoiceprintAuditor(ecapa_model_path=tmp_path / "missing.onnx")
        result = auditor.verify_session_integrity(base, [])
        assert result["status"] != "ERROR_LOADING_BASELINE"
