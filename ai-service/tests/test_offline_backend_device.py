"""Offline (chapters / answer re-STT) whisper backend: device + env isolation."""

from __future__ import annotations

import os
from unittest.mock import MagicMock

import pytest

from audit.rich_media import chapters, offline_backend


@pytest.fixture(autouse=True)
def _clean_cache():
    offline_backend.reset_offline_whisper_cache()
    yield
    offline_backend.reset_offline_whisper_cache()


def test_device_defaults_to_auto_gpu_when_visible(monkeypatch):
    monkeypatch.delenv("RICH_MEDIA_WHISPER_DEVICE", raising=False)
    assert chapters.offline_whisper_device() == "auto"


def test_device_explicit_override(monkeypatch):
    monkeypatch.setenv("RICH_MEDIA_WHISPER_DEVICE", " CUDA ")
    assert offline_backend.offline_whisper_device() == "cuda"


def test_loader_gets_model_dir_and_env_is_untouched(monkeypatch, tmp_path):
    (tmp_path / "ggml-small.bin").write_bytes(b"w")
    monkeypatch.setenv("RICH_MEDIA_WHISPER_DEVICE", "cpu")
    monkeypatch.setenv("RICH_MEDIA_WHISPER_MODEL", "small")
    monkeypatch.delenv("WHISPER_MODEL_DIR", raising=False)
    monkeypatch.setenv("BAKED_WHISPER_HOME", str(tmp_path))
    monkeypatch.delenv("WHISPER_DEVICE", raising=False)
    monkeypatch.delenv("CUDA_VISIBLE_DEVICES", raising=False)

    seen: dict = {}

    class FakeLoader:
        def __init__(self, model_name, device, compute_type, infer_lock=None, **kwargs):
            seen.update(model_name=model_name, device=device, **kwargs)
            self.model = None

        def load(self):
            self.model = MagicMock(name="backend")

    import audio.transcription.engines.model_loader as ml

    monkeypatch.setattr(ml, "WhisperModelLoader", FakeLoader)
    env_before = dict(os.environ)

    backend = chapters.get_offline_whisper_backend()

    assert backend is not None
    assert seen["device"] == "cpu"
    assert seen["model_dir"] == tmp_path
    assert seen["hide_cuda_on_cpu"] is False
    assert dict(os.environ) == env_before  # no process-wide mutation


def test_cpu_model_does_not_hide_gpu_when_asked(monkeypatch):
    """hide_cuda_on_cpu=False never writes CUDA_VISIBLE_DEVICES."""
    import sys
    import types

    from audio.transcription.engines import whisper_cpp

    fake_mod = types.ModuleType("pywhispercpp.model")
    fake_mod.Model = MagicMock(name="Model")
    monkeypatch.setitem(sys.modules, "pywhispercpp", types.ModuleType("pywhispercpp"))
    monkeypatch.setitem(sys.modules, "pywhispercpp.model", fake_mod)
    monkeypatch.delenv("CUDA_VISIBLE_DEVICES", raising=False)
    monkeypatch.delenv("GGML_CUDA_NO_PINNED", raising=False)

    whisper_cpp.load_pywhisper_model("x.bin", device="cpu", hide_cuda_on_cpu=False)
    assert "CUDA_VISIBLE_DEVICES" not in os.environ

    whisper_cpp.load_pywhisper_model("x.bin", device="cpu")
    assert os.environ.get("CUDA_VISIBLE_DEVICES") == "-1"  # legacy default kept
