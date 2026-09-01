"""Tests for TTSService — Hybrid VieNeu (VI) / Piper (EN) / fail-closed."""

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from tts_service import (
    TTSConfig,
    TTSDisabledError,
    TTSService,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_SAMPLE_RATE,
)
from config_loader import cfg

sys.path.insert(
    0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python")
)
import ai_service_pb2 as pb2


def make_tts_request(
    text: str, voice_id: str = "", session_id: str = "sess-1"
) -> pb2.TTSRequest:
    return pb2.TTSRequest(text=text, voice_id=voice_id, session_id=session_id)


class TestTTSServiceInit:
    def test_environment_overrides_apply_before_persisted_settings_load(self, monkeypatch):
        monkeypatch.setattr(cfg, "_loaded_from_db", False)
        monkeypatch.setenv("TTS_DISABLED", "true")
        monkeypatch.setenv("TTS_PROVIDER", "piper")

        service = TTSService()

        assert service.provider == "disabled"
        assert service._provider == "piper"

    def test_persisted_settings_override_bootstrap_environment(self, monkeypatch):
        monkeypatch.setattr(cfg, "_loaded_from_db", True)
        monkeypatch.setattr(
            cfg,
            "get",
            lambda key, default="": {
                "tts.disabled": "false",
                "tts.provider": "vieneu",
            }.get(key, default),
        )
        monkeypatch.setenv("TTS_DISABLED", "true")
        monkeypatch.setenv("TTS_PROVIDER", "piper")

        fake = MagicMock()
        fake.warmed = False

        def _lazy(self):
            self._vieneu = fake

        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", _lazy),
            patch.object(TTSService, "_try_init_piper", return_value=None),
        ):
            service = TTSService()

        assert service._provider == "vieneu"
        assert service.provider == "vieneu"

    def test_default_init(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        service = TTSService()
        assert service.config.sample_rate == DEFAULT_SAMPLE_RATE
        assert service.config.chunk_size == DEFAULT_CHUNK_SIZE
        assert service.config.channels == 1

    def test_custom_config(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        config = TTSConfig(
            sample_rate=16000,
            channels=2,
            bits_per_sample=8,
            chunk_size=2048,
            default_voice_id="custom_voice",
        )
        service = TTSService(config=config)
        assert service.config.default_voice_id == "custom_voice"

    def test_disabled_via_env(self, monkeypatch):
        monkeypatch.setenv("TTS_DISABLED", "true")
        service = TTSService()
        assert service.is_available is False

    def test_shutdown(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        TTSService().shutdown()

    def test_legacy_edge_provider_maps_to_vieneu(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        monkeypatch.setenv("TTS_PROVIDER", "edge")

        fake = MagicMock()
        fake.warmed = False
        fake_piper = MagicMock()

        def _lazy(self):
            self._vieneu = fake

        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", _lazy),
            patch.object(TTSService, "_try_init_piper", return_value=fake_piper),
        ):
            service = TTSService()
            assert service._provider == "vieneu"
            assert service.provider == "hybrid"


class TestTTSServiceGenerate:
    def test_empty_text_yields_nothing(self, monkeypatch):
        monkeypatch.setenv("TTS_DISABLED", "true")
        service = TTSService()
        chunks = list(service.generate(make_tts_request("")))
        assert chunks == []

    def test_disabled_raises(self, monkeypatch):
        monkeypatch.setenv("TTS_DISABLED", "true")
        service = TTSService()
        with pytest.raises(TTSDisabledError):
            list(service.generate(make_tts_request("Hello world")))

    def test_unavailable_without_providers_raises(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        monkeypatch.setenv("TTS_PROVIDER", "piper")
        with patch.object(TTSService, "_try_init_piper", return_value=None):
            service = TTSService()
            with pytest.raises(TTSDisabledError):
                list(service.generate(make_tts_request("Hello")))

    def test_vi_routes_to_vieneu(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        monkeypatch.setenv("TTS_PROVIDER", "vieneu")

        fake = MagicMock()
        fake.warmed = True
        fake.synthesize_stream.return_value = iter([b"RIFF_VI_1", b"RIFF_VI_2"])
        fake_piper = MagicMock()
        fake_piper.synthesize_stream.return_value = iter([b"RIFF_PIPER"])

        def _lazy(self):
            self._vieneu = fake

        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", _lazy),
            patch.object(TTSService, "_try_init_piper", return_value=fake_piper),
        ):
            service = TTSService()
            assert service.provider == "hybrid"
            chunks = list(service.generate(make_tts_request("Xin chào.", "vi")))

        assert len(chunks) == 2
        assert chunks[0].data == b"RIFF_VI_1"
        fake.synthesize_stream.assert_called_once()
        fake_piper.synthesize_stream.assert_not_called()

    def test_en_routes_to_piper(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        monkeypatch.setenv("TTS_PROVIDER", "vieneu")

        fake = MagicMock()
        fake.warmed = True
        fake.synthesize_stream.return_value = iter([b"RIFF_VI"])
        fake_piper = MagicMock()
        fake_piper.synthesize_stream.return_value = iter([b"RIFF_EN"])

        def _lazy(self):
            self._vieneu = fake

        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", _lazy),
            patch.object(TTSService, "_try_init_piper", return_value=fake_piper),
        ):
            service = TTSService()
            chunks = list(service.generate(make_tts_request("Hello world.", "en")))

        assert len(chunks) == 1
        assert chunks[0].data == b"RIFF_EN"
        fake.synthesize_stream.assert_not_called()
        fake_piper.synthesize_stream.assert_called_once()

    def test_vieneu_failure_falls_back_to_piper_for_vi(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        monkeypatch.setenv("TTS_PROVIDER", "vieneu")

        fake = MagicMock()
        fake.warmed = True
        fake.synthesize_stream.side_effect = RuntimeError("onnx boom")
        fake_piper = MagicMock()
        fake_piper.synthesize_stream.return_value = iter([b"RIFF_FALLBACK"])

        def _lazy(self):
            self._vieneu = fake

        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", _lazy),
            patch.object(TTSService, "_try_init_piper", return_value=fake_piper),
        ):
            service = TTSService()
            chunks = list(service.generate(make_tts_request("Xin chào.", "vi")))

        assert chunks[0].data == b"RIFF_FALLBACK"
        fake_piper.synthesize_stream.assert_called_once()

    def test_vieneu_warmup_failure_keeps_piper_hybrid_degraded(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        monkeypatch.setenv("TTS_PROVIDER", "vieneu")

        fake_vieneu = MagicMock()
        fake_vieneu.warmed = False
        fake_vieneu.bootstrap_warmup.side_effect = RuntimeError("cuda oom")

        fake_piper = MagicMock()
        fake_piper.preload = MagicMock()

        def _lazy(self):
            self._vieneu = fake_vieneu

        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", _lazy),
            patch.object(TTSService, "_try_init_piper", return_value=fake_piper),
        ):
            service = TTSService(skip_warmup=True)
            # Piper already attached at init in hybrid mode.
            assert service._piper is fake_piper
            service.bootstrap_warmup()

        assert service._vieneu is None
        assert service.provider == "piper"
        assert service._piper is fake_piper
