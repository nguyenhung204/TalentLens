"""Tests for PiperTTSEngine — splitter, HF path resolution, model ensure, streaming."""

from __future__ import annotations

import io
import sys
import wave
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from audio.synthesis.engines.piper import (  # noqa: E402
    PiperModelError,
    PiperTTSEngine,
    ensure_model_exists,
    resolve_hf_path,
    split_sentences,
)
from audio.synthesis.service import TTSDisabledError, TTSError, TTSService  # noqa: E402
from config_loader import cfg  # noqa: E402

sys.path.insert(
    0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python")
)
import ai_service_pb2 as pb2  # noqa: E402


def _make_wav(pcm: bytes = b"\x00\x00" * 100, sample_rate: int = 22050) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return buf.getvalue()


class TestResolveHfPath:
    def test_vietnamese_voice(self):
        assert (
            resolve_hf_path("vi_VN-vais1000-medium", ".onnx")
            == "vi/vi_VN/vais1000/medium/vi_VN-vais1000-medium.onnx"
        )

    def test_english_voice_json(self):
        assert (
            resolve_hf_path("en_US-lessac-medium", ".onnx.json")
            == "en/en_US/lessac/medium/en_US-lessac-medium.onnx.json"
        )

    def test_invalid_voice_id(self):
        with pytest.raises(ValueError, match="Invalid Piper voice id"):
            resolve_hf_path("broken")


class TestSplitSentences:
    def test_english_punctuation(self):
        text = (
            "Hello there my good friend today. "
            "How are you doing this afternoon my friend? "
            "I am feeling quite fine thank you!"
        )
        parts = split_sentences(text, min_words=4)
        assert len(parts) >= 2
        assert all(parts)

    def test_vietnamese_punctuation(self):
        text = "Xin chào các bạn. Hôm nay chúng ta sẽ nói về Docker. Bạn sẵn sàng chưa?"
        parts = split_sentences(text, min_words=4)
        assert len(parts) >= 2
        assert all("Docker" in p or "Xin" in p or "sẵn" in p for p in parts)

    def test_protects_nodejs_and_vue(self):
        text = (
            "We use Node.js and Vue.js in production every day. "
            "Tell me more about your experience."
        )
        parts = split_sentences(text, min_words=4)
        joined = " ".join(parts)
        assert "Node.js" in joined
        assert "Vue.js" in joined
        # Must not split after the framework dots
        assert not any(p.strip() == "js" for p in parts)

    def test_protects_http_version_and_k8s(self):
        text = (
            "Clients speak HTTP/1.1 to the gateway on Kubernetes v1.28 clusters. "
            "How would you roll out a canary?"
        )
        parts = split_sentences(text, min_words=4)
        joined = " ".join(parts)
        assert "HTTP/1.1" in joined
        assert "v1.28" in joined
        assert len(parts) == 2

    def test_protects_vs_abbreviation(self):
        text = (
            "Compare Redis vs. Memcached for session caching workloads. "
            "Which would you pick and why?"
        )
        parts = split_sentences(text, min_words=4)
        joined = " ".join(parts)
        assert "vs." in joined
        assert len(parts) == 2

    def test_protects_decimals(self):
        text = "The API returns 3.14 as the score value for v2.5 releases."
        parts = split_sentences(text, min_words=4)
        assert len(parts) == 1
        assert "3.14" in parts[0]
        assert "v2.5" in parts[0]

    def test_protects_abbreviations(self):
        text = "Use caching, e.g. Redis, for session state. Then scale workers."
        parts = split_sentences(text, min_words=4)
        joined = " ".join(parts)
        assert "e.g." in joined
        # Short trailing sentence may merge; must not cut after "e."
        assert not any(p.strip().startswith("g.") for p in parts)
        assert "Redis" in joined

    def test_merges_short_trailing_fragment(self):
        text = (
            "Hãy kể về kinh nghiệm của bạn với hệ thống phân tán. Đúng vậy."
        )
        parts = split_sentences(text, min_words=4)
        assert len(parts) == 1
        assert "Đúng vậy" in parts[0]

    def test_no_punctuation_returns_single_chunk(self):
        text = "Just a single phrase without ending punctuation"
        assert split_sentences(text) == [text]

    def test_empty_returns_empty(self):
        assert split_sentences("") == []
        assert split_sentences("   ") == []

    def test_no_empty_strings(self):
        text = "First sentence here. Second sentence here too."
        parts = split_sentences(text, min_words=3)
        assert all(p.strip() for p in parts)


class TestEnsureModelExists:
    def test_skips_when_present(self, tmp_path: Path):
        voice_id = "vi_VN-vais1000-medium"
        onnx = tmp_path / resolve_hf_path(voice_id, ".onnx")
        meta = tmp_path / resolve_hf_path(voice_id, ".onnx.json")
        onnx.parent.mkdir(parents=True)
        onnx.write_bytes(b"onnx")
        meta.write_text("{}")

        with patch("huggingface_hub.hf_hub_download") as download:
            result = ensure_model_exists(voice_id, tmp_path)
            download.assert_not_called()
            assert result == onnx

    def test_downloads_nested_paths_when_missing(self, tmp_path: Path):
        voice_id = "en_US-lessac-medium"

        def _fake_download(*, repo_id, filename, local_dir):
            dest = Path(local_dir) / filename
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(b"data")
            return str(dest)

        with patch(
            "huggingface_hub.hf_hub_download", side_effect=_fake_download
        ) as download:
            result = ensure_model_exists(voice_id, tmp_path)

        assert result == tmp_path / resolve_hf_path(voice_id, ".onnx")
        assert result.is_file()
        called_files = {c.kwargs["filename"] for c in download.call_args_list}
        assert called_files == {
            resolve_hf_path(voice_id, ".onnx"),
            resolve_hf_path(voice_id, ".onnx.json"),
        }
        assert all(
            c.kwargs["repo_id"] == "rhasspy/piper-voices"
            for c in download.call_args_list
        )

    def test_permission_error_raises_with_chown_hint(self, tmp_path: Path):
        voice_id = "en_US-lessac-medium"
        with patch(
            "huggingface_hub.hf_hub_download",
            side_effect=PermissionError("denied"),
        ):
            with pytest.raises(PiperModelError, match="chown -R 10001:10001"):
                ensure_model_exists(voice_id, tmp_path)


class TestSynthesizeStream:
    def test_one_wav_per_sentence(self, tmp_path: Path):
        engine = PiperTTSEngine(voice_dir=tmp_path)

        class FakeChunk:
            def __init__(self, data: bytes) -> None:
                self.audio_int16_bytes = data

        class FakeVoice:
            config = MagicMock(sample_rate=22050)

            def synthesize(self, text: str):
                yield FakeChunk(b"\x01\x00" * 80)

        fake_voice = FakeVoice()
        with (
            patch.object(engine, "_load_voice", return_value=fake_voice),
            patch.dict(engine._sample_rates, {"en_US-lessac-medium": 22050}),
        ):
            # Force resolve to english voice id without loading
            engine._voices["en_US-lessac-medium"] = fake_voice
            wavs = list(
                engine.synthesize_stream(
                    "This is sentence number one. This is sentence number two.",
                    voice_hint="en",
                )
            )

        assert len(wavs) == 2
        for wav in wavs:
            assert wav.startswith(b"RIFF")


class TestProviderRouting:
    def test_default_provider_is_vieneu_when_engine_constructs(self, monkeypatch):
        monkeypatch.setattr(
            cfg,
            "get",
            lambda key, default="": {"tts.disabled": "false", "tts.provider": "vieneu"}.get(key, default),
        )

        fake = MagicMock()
        fake.warmed = False

        def _lazy(self):
            self._vieneu = fake

        # Piper is mocked out too: where its voices are installed (CI) the
        # service would otherwise report "hybrid" instead of "vieneu".
        with patch.object(TTSService, "_try_init_vieneu_lazy", _lazy), patch.object(
            TTSService, "_try_init_piper", return_value=None
        ):
            service = TTSService()
            assert service.provider == "vieneu"

    def test_piper_provider_with_init_failure_is_unavailable(self, monkeypatch):
        monkeypatch.setattr(
            cfg,
            "get",
            lambda key, default="": {"tts.disabled": "false", "tts.provider": "piper"}.get(key, default),
        )
        with patch.object(TTSService, "_try_init_piper", return_value=None):
            service = TTSService()
            assert service.provider == "unavailable"
            assert service.is_available is False

    def test_piper_synth_failure_raises(self, monkeypatch):
        monkeypatch.setattr(
            cfg,
            "get",
            lambda key, default="": {"tts.disabled": "false", "tts.provider": "piper"}.get(key, default),
        )

        fake_piper = MagicMock()
        fake_piper.synthesize_stream.side_effect = PiperModelError("boom")

        with patch.object(TTSService, "_try_init_piper", return_value=fake_piper):
            service = TTSService()
            with pytest.raises(TTSError):
                list(
                    service.generate(
                        pb2.TTSRequest(
                            text="Hello world", voice_id="en", session_id="s1"
                        )
                    )
                )

    def test_disabled_still_raises(self, monkeypatch):
        monkeypatch.setattr(
            cfg,
            "get",
            lambda key, default="": {"tts.disabled": "true", "tts.provider": "piper"}.get(key, default),
        )
        service = TTSService()
        with pytest.raises(TTSDisabledError):
            list(
                service.generate(
                    pb2.TTSRequest(text="Hello", voice_id="en", session_id="s1")
                )
            )

    def test_piper_yields_one_chunk_per_sentence_wav(self, monkeypatch):
        monkeypatch.setattr(
            cfg,
            "get",
            lambda key, default="": {"tts.disabled": "false", "tts.provider": "piper"}.get(key, default),
        )

        wav1 = _make_wav()
        wav2 = _make_wav(b"\x02\x00" * 50)
        fake_piper = MagicMock()
        fake_piper.synthesize_stream.return_value = iter([wav1, wav2])

        with patch.object(TTSService, "_try_init_piper", return_value=fake_piper):
            service = TTSService()
            chunks = list(
                service.generate(
                    pb2.TTSRequest(
                        text="One. Two.",
                        voice_id="en",
                        session_id="s1",
                    )
                )
            )

        assert len(chunks) == 2
        assert chunks[0].data == wav1
        assert chunks[1].data == wav2
        assert chunks[0].data.startswith(b"RIFF")
        assert chunks[0].sequence_number == 0
        assert chunks[1].sequence_number == 1

