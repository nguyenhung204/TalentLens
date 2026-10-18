"""Unit tests for VieNeu-TTS adapter (mocked engine — no model download)."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from audio.synthesis.engines.vieneu import (  # noqa: E402
    VieNeuTTSEngine,
    apply_edge_fade,
    find_zero_crossing_cut,
    float32_to_wav_pcm16,
    normalize_peak,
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


def test_resolve_voice_and_style_vi_only(monkeypatch):
    engine = VieNeuTTSEngine(
        engine=MagicMock(),
        voice_vi="Ngọc Lan",
        style_vi="tu_nhien",
    )
    assert engine.resolve_voice("vi") == "Ngọc Lan"
    # EN is routed to Piper in hybrid mode; VieNeu always uses the VI voice.
    assert engine.resolve_voice("en") == "Ngọc Lan"
    assert engine.resolve_style("vi") == "tu_nhien"
    assert engine.resolve_style("en") == "tu_nhien"
    assert engine.resolve_voice("Custom Voice") == "Custom Voice"


def test_ensure_known_voice_falls_back_on_unknown():
    class _Engine:
        def list_preset_voices(self):
            return [("Youthful", "Trúc Ly"), ("Clear", "Minh Đức")]

    engine = VieNeuTTSEngine(engine=_Engine())
    assert engine._ensure_known_voice(_Engine(), "Trúc Ly") == "Trúc Ly"
    # Unknown voice → configured fallback is absent → first accepted preset.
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
    # ~1.0s @ 48k → first fast chunk (0.8s) + steady/tail chunk.
    frames = [
        np.zeros(24_000, dtype=np.float32),
        np.zeros(24_000, dtype=np.float32),
    ]
    fake = _StreamEngine(frames)
    engine = VieNeuTTSEngine(engine=fake, sample_rate=48_000)
    wavs = list(engine.synthesize_stream("Xin chào các bạn.", voice_hint="vi"))
    assert len(wavs) >= 2
    assert all(w.startswith(b"RIFF") for w in wavs)
    assert fake.infer_stream_calls >= 1
    assert fake.infer_calls == 0


def test_progressive_cadence_reduces_fragment_count_for_medium_sentence():
    # 48k samples (1s) with 0.80/1.50 cadence → first chunk + tail.
    frames = [np.zeros(48_000, dtype=np.float32)]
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


def test_apply_edge_fade_can_skip_internal_pack_edges():
    audio = np.ones(4800, dtype=np.float32)
    faded = apply_edge_fade(audio, 48_000, lead=False, trail=False)
    np.testing.assert_array_equal(faded, audio)
    lead_only = apply_edge_fade(audio, 48_000, lead=True, trail=False)
    assert float(lead_only[0]) < 1.0
    assert float(lead_only[-1]) == 1.0


def test_normalize_peak_boosts_quiet_audio():
    quiet = np.full(100, 0.05, dtype=np.float32)
    boosted = normalize_peak(quiet, target_peak=0.88)
    assert float(np.max(np.abs(boosted))) == pytest.approx(0.88)


class _CapturingStreamEngine(_StreamEngine):
    def __init__(self, frames: list[np.ndarray]) -> None:
        super().__init__(frames)
        self.last_text = ""

    def infer_stream(self, text: str, **kwargs):  # noqa: ARG002
        self.last_text = text
        return super().infer_stream(text, **kwargs)


def test_synthesize_stream_normalizes_english_tokens():
    frames = [np.zeros(4800, dtype=np.float32)]
    fake = _CapturingStreamEngine(frames)
    engine = VieNeuTTSEngine(engine=fake, sample_rate=48_000)
    list(engine.synthesize_stream("Chào TalentsLens.", voice_hint="vi"))
    assert "Talents Lens" in fake.last_text


def test_try_create_vieneu_engine_failure_returns_none():
    with patch(
        "audio.synthesis.engines.vieneu.VieNeuTTSEngine",
        side_effect=RuntimeError("no onnx"),
    ):
        assert try_create_vieneu_engine() is None
