"""Unit tests for whisper.cpp backend adapter + Silero ONNX VAD."""

from __future__ import annotations

import math
import threading
from unittest.mock import MagicMock

import numpy as np
import pytest

from audio.transcription.model_loader import resolve_available_ggml_path, resolve_ggml_path
from audio.transcription.silero_vad_onnx import SileroVadOnnx, WINDOW_SAMPLES
from audio.transcription.whisper_cpp_backend import (
    WhisperCppBackend,
    WhisperSegment,
    _prob_to_logprob,
)


def test_resolve_ggml_path_alias(tmp_path, monkeypatch):
    monkeypatch.setenv("WHISPER_MODEL_DIR", str(tmp_path))
    path = resolve_ggml_path("large-v3-turbo-q5_0")
    assert path.name == "ggml-large-v3-turbo-q5_0.bin"
    assert path.parent == tmp_path.resolve()


def test_resolve_ggml_path_absolute_file(tmp_path):
    f = tmp_path / "custom.bin"
    f.write_bytes(b"x")
    assert resolve_ggml_path(str(f)) == f.resolve()


def test_resolve_available_model_fails_closed_when_requested_model_is_missing(tmp_path, monkeypatch):
    monkeypatch.setenv("WHISPER_MODEL_DIR", str(tmp_path))
    (tmp_path / "ggml-base.bin").write_bytes(b"weights")

    with pytest.raises(FileNotFoundError):
        resolve_available_ggml_path("large-v3-turbo-q5_0")


def test_prob_to_logprob():
    assert _prob_to_logprob(float("nan")) == -0.2
    assert _prob_to_logprob(1.0) == pytest.approx(0.0)
    assert _prob_to_logprob(math.e**-1) == pytest.approx(-1.0)


def test_backend_empty_audio_returns_empty():
    raw = MagicMock()
    backend = WhisperCppBackend(raw, device="cpu")
    segments, info = backend.transcribe(np.zeros(0, dtype=np.float32))
    assert list(segments) == []
    assert info.language is None
    raw.transcribe.assert_not_called()


def test_backend_transcribe_under_infer_lock():
    raw = MagicMock()
    seg = MagicMock(text=" hello ", t0=0, t1=100, probability=0.9)
    raw.transcribe.return_value = [seg]
    raw.auto_detect_language.return_value = (("en", 0.95), {"en": 0.95, "vi": 0.05})

    lock = threading.Lock()
    backend = WhisperCppBackend(raw, infer_lock=lock, device="cpu")
    audio = np.zeros(16_000, dtype=np.float32)
    segments, info = backend.transcribe(
        audio,
        language=None,
        beam_size=1,
        no_speech_threshold=0.6,
        initial_prompt="Keywords: Docker.",
    )
    segs = list(segments)
    assert info.language == "en"
    assert info.language_probability == pytest.approx(0.95)
    assert len(segs) == 1
    assert isinstance(segs[0], WhisperSegment)
    assert segs[0].text == "hello"
    assert segs[0].avg_logprob < 0
    raw.transcribe.assert_called_once()


def test_backend_forced_language_skips_detect():
    raw = MagicMock()
    raw.transcribe.return_value = [MagicMock(text="xin chào", t0=0, t1=50, probability=0.8)]
    backend = WhisperCppBackend(raw, device="cpu")
    segments, info = backend.transcribe(
        np.zeros(8000, dtype=np.float32),
        language="vi",
        beam_size=5,
    )
    assert info.language == "vi"
    raw.auto_detect_language.assert_not_called()
    assert list(segments)[0].text == "xin chào"
    # Zero-detect: language + detect_language=False must reach the C++ binding.
    call_kwargs = raw.transcribe.call_args.kwargs
    assert call_kwargs.get("language") == "vi"
    assert call_kwargs.get("detect_language") is False


def test_backend_en_hard_lock_never_auto_detects():
    raw = MagicMock()
    raw.transcribe.return_value = [MagicMock(text="hello", t0=0, t1=50, probability=0.9)]
    backend = WhisperCppBackend(raw, device="cpu")
    _, info = backend.transcribe(
        np.zeros(8000, dtype=np.float32),
        language="en",
        beam_size=1,
    )
    assert info.language == "en"
    assert info.language_probability == 1.0
    raw.auto_detect_language.assert_not_called()
    assert raw.transcribe.call_args.kwargs.get("detect_language") is False


def test_silero_reset_and_noop_without_model(tmp_path):
    vad = SileroVadOnnx(model_path=tmp_path / "missing.onnx", threshold=0.5)
    assert vad.available is False
    audio = np.random.randn(WINDOW_SAMPLES * 4).astype(np.float32) * 0.1
    out = vad.trim_speech(audio)
    assert out.shape == audio.shape
    vad.reset_state()
    assert vad._state is None


def test_silero_stateful_chunks_with_fake_session():
    """Simulate ONNX session: high prob mid-utterance, carry state across windows."""
    vad = SileroVadOnnx(threshold=0.5, min_speech_duration_ms=32, min_silence_duration_ms=64, speech_pad_ms=0)
    vad._load_failed = False

    class FakeSession:
        def __init__(self) -> None:
            self.calls = 0
            self._inputs = [
                MagicMock(name="input"),
                MagicMock(name="state"),
                MagicMock(name="sr"),
            ]
            self._inputs[0].name = "input"
            self._inputs[1].name = "state"
            self._inputs[2].name = "sr"
            self._outputs = [MagicMock(name="output"), MagicMock(name="stateN")]
            self._outputs[0].name = "output"
            self._outputs[1].name = "stateN"

        def get_inputs(self):
            return self._inputs

        def get_outputs(self):
            return self._outputs

        def run(self, _out, feeds):
            self.calls += 1
            # Silero v5+ feeds context(64)+window(512)=576 samples.
            assert feeds["input"].shape[-1] == 576
            # First two windows silent, next two speech, then silence.
            prob = 0.9 if 2 <= self.calls - 1 < 4 else 0.05
            state = feeds["state"]
            state_n = state + 0.01  # mutate so we can observe carry
            return [np.array([[prob]], dtype=np.float32), state_n.astype(np.float32)]

    session = FakeSession()
    vad._session = session
    audio = np.zeros(WINDOW_SAMPLES * 6, dtype=np.float32)
    regions = vad.speech_timestamps(audio)
    assert session.calls == 6
    assert vad._state is not None
    assert regions  # found speech in the middle
    vad.reset_state()
    assert vad._state is None
    assert vad._context is None
