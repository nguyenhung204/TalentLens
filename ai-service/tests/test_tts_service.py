"""Tests for TTS provider selection from the platform-settings snapshot."""

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from config_loader import cfg
from audio.synthesis.service import DEFAULT_CHUNK_SIZE, DEFAULT_SAMPLE_RATE, TTSConfig, TTSDisabledError, TTSService

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))
import ai_service_pb2 as pb2


def request(text: str, voice_id: str = "vi") -> pb2.TTSRequest:
    return pb2.TTSRequest(text=text, voice_id=voice_id, session_id="session-1")


def settings(monkeypatch, *, disabled: str = "false", provider: str = "vieneu"):
    values = {"tts.disabled": disabled, "tts.provider": provider}
    monkeypatch.setattr(cfg, "get", lambda key, default="": values.get(key, default))


class TestTTSServiceInit:
    def test_defaults_come_from_settings_snapshot(self, monkeypatch):
        settings(monkeypatch)
        service = TTSService()
        assert service.config.sample_rate == DEFAULT_SAMPLE_RATE
        assert service.config.chunk_size == DEFAULT_CHUNK_SIZE
        assert service.config.channels == 1

    def test_disabled_via_settings(self, monkeypatch):
        settings(monkeypatch, disabled="true")
        assert TTSService().is_available is False

    def test_custom_config(self, monkeypatch):
        settings(monkeypatch)
        service = TTSService(TTSConfig(sample_rate=16000, channels=2, bits_per_sample=8, chunk_size=2048, default_voice_id="custom"))
        assert service.config.default_voice_id == "custom"

    def test_legacy_edge_provider_maps_to_vieneu(self, monkeypatch):
        settings(monkeypatch, provider="edge")
        fake = MagicMock(warmed=False)
        with patch.object(TTSService, "_try_init_vieneu_lazy", lambda self: setattr(self, "_vieneu", fake)):
            service = TTSService()
        assert service._provider == "vieneu"


class TestTTSServiceGenerate:
    def test_empty_text_yields_nothing(self, monkeypatch):
        settings(monkeypatch, disabled="true")
        assert list(TTSService().generate(request(""))) == []

    def test_disabled_raises(self, monkeypatch):
        settings(monkeypatch, disabled="true")
        with pytest.raises(TTSDisabledError):
            list(TTSService().generate(request("Xin chào")))

    def test_unavailable_piper_raises(self, monkeypatch):
        settings(monkeypatch, provider="piper")
        with patch.object(TTSService, "_try_init_piper", return_value=None):
            with pytest.raises(TTSDisabledError):
                list(TTSService().generate(request("Hello", "en")))

    def test_vietnamese_routes_to_vieneu(self, monkeypatch):
        settings(monkeypatch)
        vieneu = MagicMock(warmed=True)
        vieneu.synthesize_stream.return_value = iter([b"VI"])
        piper = MagicMock()
        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", lambda self: setattr(self, "_vieneu", vieneu)),
            patch.object(TTSService, "_try_init_piper", return_value=piper),
        ):
            chunks = list(TTSService().generate(request("Xin chào", "vi")))
        assert [chunk.data for chunk in chunks] == [b"VI"]
        piper.synthesize_stream.assert_not_called()

    def test_english_routes_to_piper(self, monkeypatch):
        settings(monkeypatch)
        vieneu = MagicMock(warmed=True)
        piper = MagicMock()
        piper.synthesize_stream.return_value = iter([b"EN"])
        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", lambda self: setattr(self, "_vieneu", vieneu)),
            patch.object(TTSService, "_try_init_piper", return_value=piper),
        ):
            chunks = list(TTSService().generate(request("Hello", "en")))
        assert [chunk.data for chunk in chunks] == [b"EN"]

    def test_vieneu_failure_falls_back_to_piper(self, monkeypatch):
        settings(monkeypatch)
        vieneu = MagicMock(warmed=True)
        vieneu.synthesize_stream.side_effect = RuntimeError("onnx boom")
        piper = MagicMock()
        piper.synthesize_stream.return_value = iter([b"FALLBACK"])
        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", lambda self: setattr(self, "_vieneu", vieneu)),
            patch.object(TTSService, "_try_init_piper", return_value=piper),
        ):
            chunks = list(TTSService().generate(request("Xin chào", "vi")))
        assert [chunk.data for chunk in chunks] == [b"FALLBACK"]

    def test_vieneu_failure_mid_stream_does_not_replay_audio(self, monkeypatch):
        """After audio was streamed, a VieNeu failure must not trigger a full
        Piper re-synthesis (sequence reset => the candidate hears it twice)."""
        from audio.synthesis.service import TTSError

        settings(monkeypatch)

        def partial_then_boom(*_args, **_kwargs):
            yield b"VI-1"
            yield b"VI-2"
            raise RuntimeError("onnx boom mid-stream")

        vieneu = MagicMock(warmed=True)
        vieneu.synthesize_stream.side_effect = partial_then_boom
        piper = MagicMock()
        piper.synthesize_stream.return_value = iter([b"FALLBACK"])
        received = []
        with (
            patch.object(TTSService, "_try_init_vieneu_lazy", lambda self: setattr(self, "_vieneu", vieneu)),
            patch.object(TTSService, "_try_init_piper", return_value=piper),
        ):
            with pytest.raises(TTSError):
                for chunk in TTSService().generate(request("Xin chào. Bạn khỏe không?", "vi")):
                    received.append((chunk.sequence_number, chunk.data))
        assert received == [(0, b"VI-1"), (1, b"VI-2")]
        piper.synthesize_stream.assert_not_called()
