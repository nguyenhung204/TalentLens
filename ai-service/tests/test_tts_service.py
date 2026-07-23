"""Tests for TTSService — Edge TTS or fail-closed when disabled/unavailable."""

import sys
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from tts_service import (
    TTSConfig,
    TTSDisabledError,
    TTSService,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_SAMPLE_RATE,
)

sys.path.insert(
    0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python")
)
import ai_service_pb2 as pb2


def make_tts_request(
    text: str, voice_id: str = "", session_id: str = "sess-1"
) -> pb2.TTSRequest:
    return pb2.TTSRequest(text=text, voice_id=voice_id, session_id=session_id)


class TestTTSServiceInit:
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

    def test_unavailable_without_edge_raises(self, monkeypatch):
        monkeypatch.delenv("TTS_DISABLED", raising=False)
        with patch.object(TTSService, "_check_edge_tts", return_value=False):
            service = TTSService()
            with pytest.raises(TTSDisabledError):
                list(service.generate(make_tts_request("Hello")))

    def test_edge_sentence_pipeline_yields_first_sentence_before_second(
        self, monkeypatch
    ):
        """First-byte: sentence 1 must leave the generator before sentence 2 finishes."""
        import sys
        import types

        monkeypatch.delenv("TTS_DISABLED", raising=False)
        monkeypatch.delenv("TTS_PROVIDER", raising=False)

        released_second = {"yes": False}
        order: list[str] = []

        class _FakeCommunicate:
            def __init__(self, text: str, voice: str) -> None:
                self.text = text
                self.voice = voice

            async def stream(self):
                if "Second" in self.text:
                    for _ in range(200):
                        if released_second["yes"]:
                            break
                        await __import__("asyncio").sleep(0.01)
                    else:
                        raise AssertionError("second sentence started too early")
                    order.append("second")
                    yield {"type": "audio", "data": b"SENT2"}
                else:
                    order.append("first")
                    yield {"type": "audio", "data": b"SENT1"}

        fake_edge = types.ModuleType("edge_tts")
        fake_edge.Communicate = _FakeCommunicate  # type: ignore[attr-defined]
        monkeypatch.setitem(sys.modules, "edge_tts", fake_edge)

        with patch.object(TTSService, "_check_edge_tts", return_value=True):
            service = TTSService()
            gen = service.generate(
                make_tts_request(
                    "First sentence is long enough here. Second sentence follows next."
                )
            )
            first = next(gen)
            assert first.data == b"SENT1"
            assert first.is_final is False
            released_second["yes"] = True
            second = next(gen)
            assert second.data == b"SENT2"
            assert second.is_final is True

        assert order == ["first", "second"]
