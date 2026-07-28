"""Unit tests for VieNeu-TTS adapter (mocked engine — no model download)."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from vieneu_tts import (  # noqa: E402
    VieNeuTTSEngine,
    find_zero_crossing_cut,
    float32_to_wav_pcm16,
    try_create_vieneu_engine,
)


class _BlockingEngine:
    """Plain object without infer_stream → forces blocking infer path."""

    sample_rate = 48_000

    def __init__(self) -> None:
        self.infer_calls = 0

    def infer(self, text: str, **kwargs):  # noqa: ARG002
        self.infer_calls += 1
        return np.zeros(4800, dtype=np.float32)


class _StreamEngine:
    sample_rate = 48_000

    def __init__(self, frames: list[np.ndarray]) -> None:
        self._frames = frames
        self.infer_stream_calls = 0
        self.infer_calls = 0

    def infer_stream(self, text: str, **kwargs):  # noqa: ARG002
        self.infer_stream_calls += 1
        yield from self._frames

    def infer(self, text: str, **kwargs):  # noqa: ARG002
        self.infer_calls += 1
        return np.zeros(4800, dtype=np.float32)


def test_float32_to_wav_pcm16_has_riff_header():
    audio = np.zeros(4800, dtype=np.float32)
    wav = float32_to_wav_pcm16(audio, 48_000)
    assert wav.startswith(b"RIFF")
    assert b"WAVE" in wav[:16]


def test_find_zero_crossing_cut_prefers_sign_change():
    # Sine-like: cross zero near index 50.
    audio = np.linspace(-0.5, 0.5, 100, dtype=np.float32)
    cut = find_zero_crossing_cut(audio, target=48, window=10)
    assert 40 <= cut <= 60
    # Cut should be near a zero crossing (adjacent samples opposite sign or ~0).
    assert abs(float(audio[cut])) < 0.05 or (
        float(audio[cut - 1]) * float(audio[min(cut, len(audio) - 1)]) <= 0
    )


def test_resolve_voice_and_style_per_language(monkeypatch):
    monkeypatch.setenv("VIENEU_VOICE_VI", "Trúc Ly")
    monkeypatch.setenv("VIENEU_VOICE_EN", "Minh Đức")
    monkeypatch.setenv("VIENEU_STYLE_VI", "tu_nhien")
    monkeypatch.setenv("VIENEU_STYLE_EN", "tin_tuc")
    engine = VieNeuTTSEngine(engine=MagicMock())
    assert engine.resolve_voice("vi") == "Trúc Ly"
    assert engine.resolve_voice("en") == "Minh Đức"
    assert engine.resolve_style("vi") == "tu_nhien"
    assert engine.resolve_style("en") == "tin_tuc"
    assert engine.resolve_voice("Custom Voice") == "Custom Voice"


def test_ensure_known_voice_falls_back_on_unknown():
    class _Engine:
        def list_preset_voices(self):
            return [("Youthful", "Trúc Ly"), ("Clear", "Minh Đức")]

    engine = VieNeuTTSEngine(engine=_Engine())
    assert engine._ensure_known_voice(_Engine(), "Trúc Ly") == "Trúc Ly"
    assert engine._ensure_known_voice(_Engine(), "Đức Trí") == "Trúc Ly"


def test_synthesize_stream_yields_one_wav_per_sentence_blocking():
    fake = _BlockingEngine()
    engine = VieNeuTTSEngine(engine=fake, sample_rate=48_000)
    wavs = list(
        engine.synthesize_stream(
            "Câu một đủ dài ở đây. Câu hai cũng đủ dài.",
            voice_hint="vi",
        )
    )
    assert len(wavs) >= 1
    for wav in wavs:
        assert wav.startswith(b"RIFF")
    assert fake.infer_calls == len(wavs)


def test_synthesize_stream_emits_multiple_mini_wavs():
    # ~0.6s @ 48k → first fast chunk + steady chunks.
    frames = [
        np.zeros(16_000, dtype=np.float32),
        np.zeros(16_000, dtype=np.float32),
    ]
    fake = _StreamEngine(frames)
    engine = VieNeuTTSEngine(engine=fake, sample_rate=48_000)
    wavs = list(engine.synthesize_stream("Xin chào các bạn.", voice_hint="vi"))
    assert len(wavs) >= 2
    assert all(w.startswith(b"RIFF") for w in wavs)
    assert fake.infer_stream_calls >= 1
    assert fake.infer_calls == 0


def test_progressive_cadence_reduces_fragment_count_for_medium_sentence():
    # 32k samples (~0.67s) should be emitted as 2 chunks with 0.25/0.45 cadence:
    # first ~12k samples + remaining tail (instead of many ~0.30s fragments).
    frames = [np.zeros(32_000, dtype=np.float32)]
    fake = _StreamEngine(frames)
    engine = VieNeuTTSEngine(engine=fake, sample_rate=48_000)
    wavs = list(engine.synthesize_stream("Xin chao tat ca moi nguoi.", voice_hint="vi"))
    assert len(wavs) == 2
    assert all(w.startswith(b"RIFF") for w in wavs)


def test_bootstrap_warmup_marks_warmed():
    fake = _BlockingEngine()
    engine = VieNeuTTSEngine(engine=fake)
    assert engine.warmed is False
    engine.bootstrap_warmup()
    assert engine.warmed is True
    assert fake.infer_calls >= 1


def test_try_create_vieneu_engine_failure_returns_none():
    with patch(
        "vieneu_tts.VieNeuTTSEngine",
        side_effect=RuntimeError("no onnx"),
    ):
        assert try_create_vieneu_engine() is None
