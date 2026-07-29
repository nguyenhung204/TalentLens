"""Unit tests for VoiceprintAuditor (spectral fallback path)."""

from __future__ import annotations

import os
import sys
import wave
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.voice_integrity import VoiceprintAuditor, spectral_embedding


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
