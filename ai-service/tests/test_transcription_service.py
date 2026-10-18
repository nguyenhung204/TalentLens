"""Tests for the TranscriptionService and transcription engines.

Validates:
- StubTranscriptionEngine accumulates chunks and emits partials/finals correctly
- WhisperTranscriptionEngine (whisper.cpp) handles missing model gracefully
- Device/compute_type auto-selection logic (cuda float16 / cpu int8)
- TranscriptionService orchestrates gRPC bidirectional streaming
- TranscriptionService emits partial results as they become available
- TranscriptionService emits final transcript when is_final=True chunk received
- Service registered in ServiceRegistry as 'transcription_service'

Requirements validated: 5.3, 5.4
"""

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import grpc
import pytest

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from audio.transcription import (
    StreamConfig,
    StubTranscriptionEngine,
    TranscriptionEngine,
    TranscriptionSegment,
    TranscriptionService,
    WhisperTranscriptionEngine,
    resolve_device_and_compute_type,
)

import ai_service_pb2 as pb2


@pytest.fixture(autouse=True)
def _disable_real_model_download(monkeypatch):
    """Unit tests must not download or initialize an STT model."""
    monkeypatch.setattr(
        WhisperTranscriptionEngine,
        "_try_load_model",
        lambda self: None,
    )


class TestStubTranscriptionEngine:
    """Tests for the StubTranscriptionEngine."""

    def test_feed_chunk_accumulates_data(self):
        """Engine should track chunk count and total bytes."""
        engine = StubTranscriptionEngine(partial_interval=3)
        segments = engine.feed_chunk(b"\x00" * 100)
        # Not at interval yet, no partials
        assert segments == []

    def test_feed_chunk_emits_partial_at_interval(self):
        """Engine should emit a partial transcription every N chunks."""
        engine = StubTranscriptionEngine(partial_interval=2)

        # First chunk - no partial
        segments = engine.feed_chunk(b"\x00" * 50)
        assert segments == []

        # Second chunk - at interval, should emit partial
        segments = engine.feed_chunk(b"\x01" * 50)
        assert len(segments) == 1
        assert segments[0].is_final is False
        assert "2 chunks" in segments[0].text
        assert "100 bytes" in segments[0].text

    def test_feed_chunk_emits_multiple_partials(self):
        """Engine should emit partials at every interval."""
        engine = StubTranscriptionEngine(partial_interval=1)

        # Every chunk should produce a partial
        for i in range(3):
            segments = engine.feed_chunk(b"\x00" * 10)
            assert len(segments) == 1
            assert segments[0].is_final is False

    def test_finalize_emits_final_segment(self):
        """finalize() should emit a final transcription with byte summary."""
        engine = StubTranscriptionEngine()
        engine.feed_chunk(b"\x00" * 200)
        engine.feed_chunk(b"\x01" * 300)

        segments = engine.finalize()
        assert len(segments) == 1
        assert segments[0].is_final is True
        assert "2 chunks" in segments[0].text
        assert "500 bytes" in segments[0].text

    def test_finalize_empty_returns_empty(self):
        """finalize() with no data should return empty list."""
        engine = StubTranscriptionEngine()
        segments = engine.finalize()
        assert segments == []

    def test_reset_clears_state(self):
        """reset() should clear accumulated state."""
        engine = StubTranscriptionEngine()
        engine.feed_chunk(b"\x00" * 100)
        engine.reset()

        # After reset, finalize should return empty
        segments = engine.finalize()
        assert segments == []

    def test_default_partial_interval(self):
        """Default partial interval should be 5."""
        engine = StubTranscriptionEngine()
        # Feed 4 chunks - no partials
        for _ in range(4):
            segments = engine.feed_chunk(b"\x00" * 10)
            assert segments == []

        # 5th chunk should emit partial
        segments = engine.feed_chunk(b"\x00" * 10)
        assert len(segments) == 1
        assert segments[0].is_final is False


class TestDeviceComputeTypeSelection:
    """Tests for resolve_device_and_compute_type auto-selection logic."""

    def test_auto_detect_cuda_available(self):
        """With no overrides and CUDA available, should pick cuda/float16."""
        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            with patch.dict("os.environ") as env:
                env.pop("WHISPER_DEVICE", None)
                env.pop("WHISPER_COMPUTE_TYPE", None)
                assert resolve_device_and_compute_type() == ("cuda", "float16")

    def test_auto_detect_cuda_unavailable(self):
        """With no overrides and no CUDA, should pick cpu/int8."""
        with patch("audio.transcription.device.cuda_is_available", return_value=False):
            with patch.dict("os.environ") as env:
                env.pop("WHISPER_DEVICE", None)
                env.pop("WHISPER_COMPUTE_TYPE", None)
                assert resolve_device_and_compute_type() == ("cpu", "int8")

    def test_explicit_device_override(self):
        """The DB-backed caller passes the device explicitly."""
        with patch("audio.transcription.device.cuda_is_available", return_value=True):
            assert resolve_device_and_compute_type("cpu", "") == ("cpu", "int8")

    def test_explicit_compute_type_from_settings(self):
        """The DB-backed caller passes the selected compute label explicitly."""
        assert resolve_device_and_compute_type("cuda", "int8_float16") == (
            "cuda",
            "int8_float16",
        )

    def test_explicit_args_do_not_depend_on_env(self):
        """Stream engine settings are independent from process environment."""
        with patch.dict(
            "os.environ", {"WHISPER_DEVICE": "cpu", "WHISPER_COMPUTE_TYPE": "int8"}
        ):
            assert resolve_device_and_compute_type("cuda", "float16") == (
                "cuda",
                "float16",
            )

    def test_auto_keyword_triggers_detection(self):
        """device='auto' should fall through to CUDA detection."""
        with patch("audio.transcription.device.cuda_is_available", return_value=False):
            device, compute_type = resolve_device_and_compute_type("auto", None)
            assert device == "cpu"
            assert compute_type == "int8"

    def test_engine_stores_resolved_device(self):
        """Engine should resolve and store device/compute_type at init."""
        with patch("audio.transcription.device.cuda_is_available", return_value=False):
            engine = WhisperTranscriptionEngine(model_name="tiny", device="cpu")
            assert engine._device == "cpu"
            assert engine._compute_type == "int8"


class TestWhisperTranscriptionEngine:
    """Tests for the WhisperTranscriptionEngine (graceful degradation)."""

    def test_instantiate_whisper_resolves_ggml_path(self, monkeypatch, tmp_path):
        ggml = tmp_path / "ggml-tiny.bin"
        ggml.write_bytes(b"fake-weights")
        monkeypatch.setenv("WHISPER_MODEL_DIR", str(tmp_path))
        calls: list[dict] = []

        def fake_load(path, *, device="cpu", n_threads=None):
            calls.append({"path": path, "device": device, "n_threads": n_threads})
            return MagicMock(name="raw-model")

        monkeypatch.setattr(
            "audio.transcription.model_loader.load_pywhisper_model", fake_load
        )
        engine = WhisperTranscriptionEngine(model_name="tiny", device="cpu")
        backend = engine._instantiate_whisper("tiny")
        assert len(calls) == 1
        assert calls[0]["path"].endswith("ggml-tiny.bin")
        assert calls[0]["device"] == "cpu"
        assert backend is not None

    def test_instantiate_whisper_missing_file_raises(self, monkeypatch, tmp_path):
        monkeypatch.setenv("WHISPER_MODEL_DIR", str(tmp_path))
        engine = WhisperTranscriptionEngine(model_name="tiny", device="cpu")
        with pytest.raises(FileNotFoundError):
            engine._instantiate_whisper("tiny")

    def test_init_without_pywhispercpp_installed(self):
        """Engine should initialize gracefully when pywhispercpp is not installed."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        assert isinstance(engine, TranscriptionEngine)

    def test_feed_chunk_without_model(self):
        """feed_chunk should return empty when model is not loaded."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        if not engine._loaded:
            segments = engine.feed_chunk(b"\x00" * 1000)
            assert segments == []

    def test_finalize_without_model_returns_message(self):
        """finalize should return empty segment with detected_language='unknown' when model is not available."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        if not engine._loaded:
            # Enough bytes to exit WebM-header wait and land in the PCM path.
            engine.feed_chunk(b"\x00" * 65_000)
            segments = engine.finalize()
            assert len(segments) == 1
            assert segments[0].is_final is True
            assert segments[0].text == ""
            assert segments[0].detected_language == "unknown"

    def test_finalize_empty_buffer_without_model(self):
        """finalize with empty buffer should return empty."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        if not engine._loaded:
            segments = engine.finalize()
            assert segments == []

    def test_reset_clears_buffer(self):
        """reset() should clear the audio buffer."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        engine.feed_chunk(b"\x00" * 1000)
        engine.reset()
        assert len(engine._audio_buffer) == 0


# 3 seconds of 16 kHz mono int16 PCM at speech-level amplitude (0x4000).
# The engine's energy gate skips Whisper entirely on near-silent buffers,
# so tests exercising transcription must feed audio with real energy.
LOUD_PCM_3S = b"\x00\x40" * 48_000


class TestLanguageLocking:
    """Tests for language hinting and vi/en-constrained detection locking."""

    def _make_fake_model(self, detected="ar", probability=0.4, all_probs=None):
        """Build a fake whisper.cpp backend returning fixed segments/info."""
        segment = MagicMock()
        segment.text = "xin chào"
        segment.no_speech_prob = 0.1
        segment.avg_logprob = -0.2
        info = MagicMock()
        info.language = detected
        info.language_probability = probability
        info.all_language_probs = all_probs
        model = MagicMock()
        model.transcribe.return_value = (iter([segment]), info)
        return model, info

    def test_set_language_hint_accepts_supported_languages(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        engine.set_language_hint("vi")
        assert engine._language_hint == "vi"
        engine.set_language_hint(" EN ")
        assert engine._language_hint == "en"

    def test_set_language_hint_rejects_unsupported_languages(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        engine.set_language_hint("fr")
        assert engine._language_hint is None
        engine.set_language_hint(None)
        assert engine._language_hint is None

    def _enable_gpu_partials(self, engine: WhisperTranscriptionEngine) -> None:
        """Tests that assert mid-utterance partials need GPU pacing (CPU is commit-only).

        Also installs a pass-through Silero mock so infer gates (RMS/VAD) do not
        block synthetic LOUD_PCM from reaching the fake whisper backend.
        """
        import numpy as np

        engine._device = "cuda"
        vad = MagicMock()
        vad.last_max_prob = 0.95
        vad.reset_state = MagicMock()
        vad.trim_speech.side_effect = lambda audio: np.asarray(
            audio, dtype=np.float32
        ).reshape(-1)
        engine._vad = vad

    def test_hint_is_prior_when_force_language_disabled(self):
        """With STT_FORCE_LANGUAGE=false the session language is only a prior:
        the first decode auto-detects (language=None) instead of force-locking."""
        engine = WhisperTranscriptionEngine(
            model_name="tiny", config=StreamConfig(force_language=False)
        )
        model, _ = self._make_fake_model(detected="vi", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)
        engine.set_language_hint("en")

        # Hint stored as a prior, but decode language stays unlocked.
        assert engine._language_hint == "en"
        assert engine._locked_language is None

        segments = engine.feed_chunk(LOUD_PCM_3S)

        assert model.transcribe.call_args_list[0].kwargs["language"] is None
        assert engine._locked_language == "vi"
        assert segments[0].detected_language == "vi"

    def test_default_config_hard_locks_session_language(self):
        """Default StreamConfig.force_language=True hard-locks on set_language_hint."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        assert engine._config.force_language is True
        engine.set_language_hint("vi")
        assert engine._locked_language == "vi"

    def test_hint_hard_locks_when_force_language_enabled(self):
        """With STT_FORCE_LANGUAGE=true the hint hard-locks the decode language."""
        engine = WhisperTranscriptionEngine(
            model_name="tiny", config=StreamConfig(force_language=True)
        )
        model, _ = self._make_fake_model()
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)
        engine.set_language_hint("vi")

        assert engine._locked_language == "vi"

        segments = engine.feed_chunk(LOUD_PCM_3S)

        assert model.transcribe.call_args.kwargs["language"] == "vi"
        # Mid-utterance partials use greedy decoding (beam=1) for low CPU latency.
        assert model.transcribe.call_args.kwargs["beam_size"] == 1
        assert model.transcribe.call_args.kwargs["vad_filter"] is True
        assert model.transcribe.call_args.kwargs["compression_ratio_threshold"] == 2.4
        assert model.transcribe.call_args.kwargs["no_speech_threshold"] == 0.72
        assert model.transcribe.call_args.kwargs["entropy_threshold"] == 2.2
        assert model.transcribe.call_args.kwargs["condition_on_previous_text"] is False
        assert "initial_prompt" in model.transcribe.call_args.kwargs
        assert "vad_parameters" in model.transcribe.call_args.kwargs
        assert model.transcribe.call_args.kwargs["vad_parameters"]["speech_pad_ms"] <= 600
        assert len(segments) == 1
        assert segments[0].detected_language == "vi"

    def test_detection_locks_to_supported_language(self):
        """When whisper detects an unsupported language on a *partial*, the
        engine locks to the best-scoring supported language but does not pay
        for a second decode — the wrong-language partial is dropped and the
        next partial decodes with the locked language."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, info = self._make_fake_model(
            detected="ar",
            probability=0.7,
            all_probs=[("ar", 0.7), ("vi", 0.3), ("en", 0.1)],
        )

        def _fresh_result(*args, **kwargs):
            segment = MagicMock()
            segment.text = "xin chào"
            return (iter([segment]), info)

        model.transcribe.side_effect = _fresh_result
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        segments = engine.feed_chunk(LOUD_PCM_3S)

        assert model.transcribe.call_count == 1
        assert model.transcribe.call_args_list[0].kwargs["language"] is None
        assert model.transcribe.call_args_list[0].kwargs["priority"] == "partial"
        assert engine._locked_language == "vi"
        assert segments == []

    def test_detection_mismatch_on_final_re_transcribes(self):
        """Finals still re-decode with the newly locked language (accuracy)."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, info = self._make_fake_model(
            detected="ar",
            probability=0.7,
            all_probs=[("ar", 0.7), ("vi", 0.3), ("en", 0.1)],
        )

        def _fresh_result(*args, **kwargs):
            segment = MagicMock()
            segment.text = "xin chào"
            segment.no_speech_prob = 0.1
            segment.avg_logprob = -0.2
            return (iter([segment]), info)

        model.transcribe.side_effect = _fresh_result
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        text = engine._run_whisper(LOUD_PCM_3S, is_final=True)

        assert model.transcribe.call_count == 2
        assert model.transcribe.call_args_list[0].kwargs["language"] is None
        assert model.transcribe.call_args_list[1].kwargs["language"] == "vi"
        assert model.transcribe.call_args_list[1].kwargs["priority"] == "final"
        assert engine._locked_language == "vi"
        assert text == "xin chào"

    def test_partial_skipped_when_backend_busy_keeps_hypothesis(self):
        """A partial yields to a pending final: no decode, prior partial kept."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="vi", probability=0.9)
        model.busy_for_partial.return_value = True
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)
        engine.set_language_hint("vi")
        engine._current_hypothesis = "xin chào các"

        segments = engine.feed_chunk(LOUD_PCM_3S)

        assert segments == []
        model.transcribe.assert_not_called()
        assert engine._current_hypothesis == "xin chào các"

    def test_partial_skipped_on_inference_busy_from_backend(self):
        """Race: pre-check passed but the gate refused the partial."""
        from audio.transcription.engines.whisper_cpp import InferenceBusy

        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="vi", probability=0.9)
        model.busy_for_partial.return_value = False
        model.transcribe.side_effect = InferenceBusy("busy")
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)
        engine.set_language_hint("vi")
        engine._current_hypothesis = "previous partial"

        segments = engine.feed_chunk(LOUD_PCM_3S)

        assert segments == []
        assert engine._current_hypothesis == "previous partial"

    def test_supported_detection_locks_without_retranscribe(self):
        """A supported detected language is locked with a single pass."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        segments = engine.feed_chunk(LOUD_PCM_3S)

        assert model.transcribe.call_count == 1
        assert engine._locked_language == "en"
        assert segments[0].detected_language == "en"

    def test_locked_language_used_for_subsequent_partials(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="vi", probability=0.8)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        engine.feed_chunk(LOUD_PCM_3S)
        # Re-arm the fake iterator for the second call
        segment = MagicMock()
        segment.text = "tiếp theo"
        segment.no_speech_prob = 0.1
        segment.avg_logprob = -0.2
        model.transcribe.return_value = (iter([segment]), MagicMock(language="vi"))
        # Partials are paced by wall clock as well as audio; simulate the
        # partial interval having elapsed since the first whisper call.
        engine._last_transcribe_time = 0.0
        engine.feed_chunk(LOUD_PCM_3S)

        assert model.transcribe.call_args.kwargs["language"] == "vi"

    def test_filters_low_confidence_segments(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        rejected_silence = MagicMock(
            text="hallucination",
            no_speech_prob=0.9,
            avg_logprob=-0.2,
            start=0.0,
            end=0.5,
        )
        # R4-T2: below the logprob floor on audible audio → kept (lowConfidence).
        kept_low_logprob = MagicMock(
            text="unlikely",
            no_speech_prob=0.1,
            avg_logprob=-1.2,  # below STT_LOGPROB_THRESHOLD (-1.0)
            start=0.5,
            end=1.0,
        )
        accepted = MagicMock(
            text="I built APIs",
            no_speech_prob=0.1,
            avg_logprob=-0.2,
            start=1.0,
            end=1.5,
        )
        info = MagicMock(language="en", language_probability=0.9)
        model = MagicMock()
        model.transcribe.return_value = (
            iter([rejected_silence, kept_low_logprob, accepted]),
            info,
        )
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        segments = engine.feed_chunk(LOUD_PCM_3S)

        assert [segment.text for segment in segments] == ["unlikely I built APIs"]

    def test_silero_empty_trim_skips_whisper(self):
        """When Silero finds no speech, do not force whisper on the window —
        that path produced silence hallucinations for the candidate."""
        import numpy as np

        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        empty_vad = MagicMock()
        empty_vad.trim_speech.return_value = np.zeros(0, dtype=np.float32)
        empty_vad.last_max_prob = 0.05
        engine._vad = empty_vad

        segments = engine.feed_chunk(LOUD_PCM_3S)

        assert model.transcribe.call_count == 0
        assert segments == []
        empty_vad.trim_speech.assert_called()

    def test_low_rms_skips_whisper_before_infer(self):
        """Near-silence must not reach GPU even if VAD is disabled."""
        engine = WhisperTranscriptionEngine(
            model_name="tiny",
            config=StreamConfig(vad_filter=False, infer_min_rms=400),
        )
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)
        engine._vad = None

        quiet = b"\x00\x01" * 48_000  # ~3s near-silence
        segments = engine.feed_chunk(quiet)
        assert model.transcribe.call_count == 0
        assert segments == []

    def test_low_vad_prob_skips_whisper_before_infer(self):
        """Silero max_prob below infer gate must skip GPU."""
        import numpy as np

        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        weak_vad = MagicMock()
        # Non-empty trim but weak speech probability.
        weak_vad.trim_speech.return_value = np.ones(16_000, dtype=np.float32) * 0.1
        weak_vad.last_max_prob = 0.12
        engine._vad = weak_vad

        segments = engine.feed_chunk(LOUD_PCM_3S)
        assert model.transcribe.call_count == 0
        assert segments == []

    def test_mid_vad_prob_below_raised_gate_skips_whisper(self):
        """Room chatter ~0.55–0.70 must not open Whisper after raising gate to 0.75."""
        import numpy as np

        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        mid_vad = MagicMock()
        mid_vad.trim_speech.return_value = np.ones(16_000, dtype=np.float32) * 0.1
        mid_vad.last_max_prob = 0.62
        engine._vad = mid_vad

        segments = engine.feed_chunk(LOUD_PCM_3S)
        assert model.transcribe.call_count == 0
        assert segments == []

    def test_short_noise_spike_skips_even_with_mid_high_vad(self):
        """Chair scrape: short + RMS≥2000 + vad<0.85 → drop before infer."""
        import numpy as np

        engine = WhisperTranscriptionEngine(
            model_name="tiny",
            config=StreamConfig(
                infer_min_vad_prob=0.50,  # isolate spike gate from raised VAD floor
                noise_spike_rms=2000,
                noise_spike_max_sec=1.2,
                noise_spike_min_vad_prob=0.85,
                min_transcribe_seconds=0.5,
            ),
        )
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        mid_vad = MagicMock()
        # ~0.8s of loud PCM (under spike max 1.2s).
        spike = b"\x00\x70" * 12_800
        mid_vad.trim_speech.return_value = np.ones(12_800, dtype=np.float32) * 0.4
        mid_vad.last_max_prob = 0.72
        engine._vad = mid_vad

        segments = engine.feed_chunk(spike)
        assert model.transcribe.call_count == 0
        assert segments == []

    def test_long_utterance_slides_without_force_commit(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        info = MagicMock(language="en", language_probability=0.9)
        model = MagicMock()
        model.transcribe.side_effect = lambda *args, **kwargs: (iter([]), info)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        # 15s of speech-level PCM is under max_utterance (16s): buffer retained,
        # no force-commit yet (empty hypotheses from the stub).
        engine.feed_chunk(LOUD_PCM_3S * 5)

        max_bytes = int(engine._config.max_utterance_seconds * 16_000 * 2)
        assert len(engine._audio_buffer) <= max_bytes
        assert engine._transcript_parts == []
        assert model.transcribe.call_count >= 1

    def test_utterance_committed_on_trailing_pause(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        speech = b"\x00\x40" * 32_000  # 2s of speech
        pause = b"\x00" * 57_600  # 1.8s > 1.5s trailing silence ends the utterance
        segments = engine.feed_chunk(speech + pause)

        assert len(segments) == 1
        assert segments[0].is_final is True
        assert segments[0].text == "xin chào"
        # Utterance commit clears parts so the next answer starts fresh.
        assert engine._transcript_parts == []
        assert len(engine._audio_buffer) == 0

    def test_rejects_degenerate_whisper_hypothesis(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        bad = MagicMock(
            text="la la la la la la la la la la",
            no_speech_prob=0.1,
            avg_logprob=-0.2,
        )
        info = MagicMock(language="en", language_probability=0.9)
        model = MagicMock()
        model.transcribe.return_value = (iter([bad]), info)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        segments = engine.feed_chunk(LOUD_PCM_3S)
        assert segments == []

    def test_rejects_known_youtube_hallucination(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        bad = MagicMock(
            text="Thanks for watching!",
            no_speech_prob=0.1,
            avg_logprob=-0.2,
        )
        info = MagicMock(language="en", language_probability=0.9)
        model = MagicMock()
        model.transcribe.return_value = (iter([bad]), info)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        segments = engine.feed_chunk(LOUD_PCM_3S)
        assert segments == []

    def test_pause_after_speech_does_not_wipe_utterance(self):
        """Quiet recent window must wait for trailing-silence commit, not trim speech."""
        # Disable partials so this test isolates the trailing-silence *commit*
        # gate (partials are a separate, time-paced path).
        engine = WhisperTranscriptionEngine(
            model_name="tiny",
            config=StreamConfig(
                cpu_partial_interval_seconds=0.0, partial_interval_seconds=0.0
            ),
        )
        model = MagicMock()
        engine._model = model
        engine._loaded = True
        engine._device = "cpu"  # commit-on-pause only (no mid-speech partials)

        speech = b"\x00\x40" * 48_000  # 3s speech
        quiet = b"\x00" * 16_000  # 0.5s quiet — below trailing-silence window
        engine.feed_chunk(speech + quiet)

        # Speech must still be buffered; wiping it was the "no STT" bug.
        assert len(engine._audio_buffer) > 48_000
        # No trailing-silence commit yet (0.5s < 0.9s), and partials are disabled.
        model.transcribe.assert_not_called()

    def test_silence_never_reaches_whisper(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model = MagicMock()
        engine._model = model
        engine._loaded = True

        segments = engine.feed_chunk(b"\x00" * 96_000)  # 3s of room tone

        assert segments == []
        model.transcribe.assert_not_called()
        # Idle audio is capped so silence cannot grow the buffer unboundedly.
        assert len(engine._audio_buffer) <= 16_000

    def test_brief_noise_spike_does_not_reach_whisper(self):
        """A single loud 100 ms block must not open a transcription window."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model = MagicMock()
        engine._model = model
        engine._loaded = True

        spike = b"\x00\x40" * 1_600  # 100 ms loud
        quiet = b"\x00" * (32_000 - len(spike))  # rest of 1s silent
        # Feed >1s so MIN_TRANSCRIBE passes, but speech energy < 0.4s
        segments = engine.feed_chunk((spike + quiet) * 2)

        assert segments == []
        model.transcribe.assert_not_called()

    @patch("audio.transcription.whisper_engine.IncrementalContainerDecoder")
    def test_webm_is_incrementally_decoded_to_pcm(self, decoder_type):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)
        decoder = decoder_type.return_value
        decoder.poll.return_value = LOUD_PCM_3S

        segments = engine.feed_chunk(b"\x1a\x45\xdf\xa3webm-data")

        decoder_type.assert_called_once_with("webm", 16_000)
        decoder.feed.assert_called_once_with(b"\x1a\x45\xdf\xa3webm-data")
        assert len(segments) == 1
        # A mid-utterance partial keeps the buffer for context (no commit yet).
        assert len(engine._audio_buffer) == len(LOUD_PCM_3S)

    @patch("audio.transcription.whisper_engine.IncrementalContainerDecoder")
    def test_ebml_magic_recovers_from_pending_unknown(self, decoder_type):
        """Pre-header junk must stay pending (not PCM); EBML then opens WebM."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        decoder = decoder_type.return_value
        decoder.poll.return_value = b""

        engine.feed_chunk(b"\x00\x01\x02\x03not-a-container")
        assert engine._format is None
        assert len(engine._pending_container_bytes) > 0
        assert len(engine._audio_buffer) == 0

        engine.feed_chunk(b"\x1a\x45\xdf\xa3fresh-webm")
        assert engine._format == "webm"
        assert len(engine._pending_container_bytes) == 0
        decoder_type.assert_called_with("webm", 16_000)
        decoder.feed.assert_called_with(b"\x1a\x45\xdf\xa3fresh-webm")

    @patch("audio.transcription.whisper_engine.IncrementalContainerDecoder")
    def test_new_ebml_restarts_webm_decoder(self, decoder_type):
        """MediaRecorder pause/resume after TTS starts a new WebM segment."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True
        first = MagicMock()
        first.poll.return_value = LOUD_PCM_3S
        second = MagicMock()
        second.poll.return_value = b""
        decoder_type.side_effect = [first, second]

        engine.feed_chunk(b"\x1a\x45\xdf\xa3segment-one")
        assert engine._format == "webm"
        assert len(engine._audio_buffer) == len(LOUD_PCM_3S)

        engine.feed_chunk(b"\x1a\x45\xdf\xa3segment-two")
        assert engine._format == "webm"
        assert engine._audio_buffer == bytearray()
        first.close.assert_called_once()
        assert decoder_type.call_count == 2
        second.feed.assert_called_once_with(b"\x1a\x45\xdf\xa3segment-two")

    def test_backlog_drain_does_not_multiply_partials(self):
        """When queued chunks drain faster than real time (client already
        disconnected), audio-based pacing alone would re-run whisper on nearly
        every chunk; wall-clock pacing must suppress those extra partials."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        model, _ = self._make_fake_model(detected="en", probability=0.9)

        def _fresh_result(*args, **kwargs):
            segment = MagicMock()
            segment.text = "hello"
            segment.no_speech_prob = 0.1
            segment.avg_logprob = -0.2
            return (iter([segment]), MagicMock(language="en"))

        model.transcribe.side_effect = _fresh_result
        engine._model = model
        engine._loaded = True
        self._enable_gpu_partials(engine)

        # Three back-to-back 3s chunks (9s of audio in ~0s of wall time).
        # Only the first should produce a whisper partial; the rest are
        # backlog and wait for a commit or the wall-clock interval.
        engine.feed_chunk(LOUD_PCM_3S)
        engine.feed_chunk(LOUD_PCM_3S)
        engine.feed_chunk(LOUD_PCM_3S)

        assert model.transcribe.call_count == 1

        # Crossing max utterance slides the window but does not force a
        # second whisper call without wall-clock/partial pacing.
        engine.feed_chunk(LOUD_PCM_3S)
        assert model.transcribe.call_count == 1
        assert len(engine._audio_buffer) <= int(16.0 * 16_000 * 2)
        assert engine._transcript_parts == []

    def test_finalize_caps_backlog_audio(self):
        """finalize() must run a single bounded whisper pass, never grind
        through minutes of backlog audio after the stream has ended."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        self._enable_gpu_partials(engine)
        model, _ = self._make_fake_model(detected="en", probability=0.9)
        engine._model = model
        engine._loaded = True

        # Simulate 60s of undrained speech backlog at finalize time.
        engine._audio_buffer.extend(LOUD_PCM_3S * 20)
        segments = engine.finalize()

        assert model.transcribe.call_count == 1
        transcribed_samples = model.transcribe.call_args.args[0].shape[0]
        # Capped at STREAM_FINALIZE_MAX_SECONDS (16s @ 16kHz).
        assert transcribed_samples <= 16 * 16_000
        assert len(segments) == 1
        assert segments[0].is_final is True
        assert len(engine._audio_buffer) == 0

    def test_overlap_text_is_not_duplicated(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")

        engine._append_deduplicated("hello from the interview")
        engine._append_deduplicated("the interview platform")

        assert " ".join(engine._transcript_parts) == "hello from the interview platform"

    def test_reset_clears_language_state(self):
        engine = WhisperTranscriptionEngine(model_name="tiny")
        engine.set_language_hint("vi")
        engine._locked_language = "en"
        engine.reset()
        assert engine._language_hint is None
        assert engine._locked_language is None

    def test_resolve_supported_language_no_signal(self):
        info = MagicMock()
        info.language = "th"
        info.all_language_probs = None
        assert (
            WhisperTranscriptionEngine._resolve_supported_language(info) is None
        )

    def test_process_stream_passes_hint_to_engine(self):
        """TranscriptionService should forward the language hint to the engine."""
        engine = WhisperTranscriptionEngine(model_name="tiny")
        service = TranscriptionService(engine=engine)
        context = MagicMock(spec=grpc.ServicerContext)
        context.is_active.return_value = True

        stream_engine = engine.create_stream_engine()
        with (
            patch.object(
                engine,
                "create_stream_engine",
                return_value=stream_engine,
            ),
            patch.object(
                stream_engine,
                "set_language_hint",
                wraps=stream_engine.set_language_hint,
            ) as set_hint,
        ):
            chunks = [
                pb2.AudioChunk(
                    data=b"\x00" * 10,
                    session_id="s1",
                    sequence_number=0,
                    is_final=False,
                ),
            ]
            list(service.process_stream(iter(chunks), context, language_hint="vi"))

        set_hint.assert_called_once_with("vi")


class TestTranscriptionService:
    """Tests for the TranscriptionService gRPC stream processing."""

    @pytest.fixture
    def context(self):
        """Create a mock gRPC context."""
        ctx = MagicMock(spec=grpc.ServicerContext)
        ctx.is_active.return_value = True
        return ctx

    @pytest.fixture
    def service(self):
        """Create a TranscriptionService with stub engine."""
        return TranscriptionService(engine=StubTranscriptionEngine(partial_interval=2))

    def test_process_stream_emits_partial_results(self, service, context):
        """process_stream should emit partial TranscriptionResults during streaming."""
        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x01" * 100, session_id="s1", sequence_number=1, is_final=False),
            pb2.AudioChunk(data=b"\x02" * 100, session_id="s1", sequence_number=2, is_final=True),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # With partial_interval=2, chunk #2 should produce a partial
        # Final chunk should trigger finalize
        partial_results = [
            r for r in results
            if r.HasField("transcription") and not r.transcription.is_final
        ]
        final_results = [
            r for r in results
            if r.HasField("transcription") and r.transcription.is_final
        ]

        assert len(partial_results) >= 1
        assert len(final_results) >= 1

    def test_process_stream_emits_final_on_is_final_chunk(self, service, context):
        """process_stream should emit a final transcription when is_final=True chunk arrives."""
        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x01" * 100, session_id="s1", sequence_number=1, is_final=True),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # Should have at least one final transcription
        final_results = [
            r for r in results
            if r.HasField("transcription") and r.transcription.is_final
        ]
        assert len(final_results) >= 1
        # The final result text should be non-empty (stub produces summary)
        assert final_results[-1].transcription.text != ""

    def test_process_stream_single_final_chunk(self, service, context):
        """A single final chunk should still produce a final transcription."""
        chunks = [
            pb2.AudioChunk(data=b"\x00" * 50, session_id="s1", sequence_number=0, is_final=True),
        ]

        results = list(service.process_stream(iter(chunks), context))

        final_results = [
            r for r in results
            if r.HasField("transcription") and r.transcription.is_final
        ]
        assert len(final_results) >= 1

    def test_process_stream_empty_iterator(self, service, context):
        """Empty stream should produce no results."""
        results = list(service.process_stream(iter([]), context))
        assert results == []

    def test_process_stream_respects_cancelled_context(self, context):
        """process_stream should stop when context is cancelled."""
        context.is_active.return_value = False
        service = TranscriptionService(engine=StubTranscriptionEngine())

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=i, is_final=False)
            for i in range(10)
        ]

        results = list(service.process_stream(iter(chunks), context))
        # Should stop immediately since context is not active
        assert results == []

    def test_process_stream_cancelled_mid_stream_skips_finalize(self, context):
        """A stream cancelled mid-flight must stop feeding the engine and
        must NOT run finalize (no post-disconnect whisper grinding)."""

        class RecordingEngine(TranscriptionEngine):
            def __init__(self):
                self.chunks_fed = 0
                self.finalized = False

            def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
                self.chunks_fed += 1
                return []

            def finalize(self) -> list[TranscriptionSegment]:
                self.finalized = True
                return [TranscriptionSegment(text="late", is_final=True)]

            def reset(self) -> None:
                pass

        engine = RecordingEngine()
        service = TranscriptionService(engine=engine)
        # Active for the first chunk, cancelled afterwards.
        context.is_active.side_effect = [True, False, False, False, False]

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=i, is_final=False)
            for i in range(4)
        ]

        results = list(service.process_stream(iter(chunks), context))

        assert engine.chunks_fed == 1
        assert engine.finalized is False
        assert results == []

    def test_process_stream_with_custom_engine(self, context):
        """process_stream should use the provided engine."""

        class CountingEngine(TranscriptionEngine):
            def __init__(self):
                self.chunks_fed = 0
                self.finalized = False

            def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
                self.chunks_fed += 1
                return [TranscriptionSegment(text=f"chunk_{self.chunks_fed}", is_final=False)]

            def finalize(self) -> list[TranscriptionSegment]:
                self.finalized = True
                return [TranscriptionSegment(text="done", is_final=True)]

            def reset(self) -> None:
                self.chunks_fed = 0
                self.finalized = False

        engine = CountingEngine()
        service = TranscriptionService(engine=engine)

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 50, session_id="s1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x01" * 50, session_id="s1", sequence_number=1, is_final=False),
            pb2.AudioChunk(data=b"\x02" * 50, session_id="s1", sequence_number=2, is_final=True),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # Engine should have been fed 3 chunks (2 non-final + 1 final's data)
        assert engine.chunks_fed == 3
        assert engine.finalized is True

        # Should have partial results from each non-final chunk + final chunk data + finalize
        transcription_results = [r for r in results if r.HasField("transcription")]
        assert len(transcription_results) >= 3

        # Last should be final
        final_results = [r for r in transcription_results if r.transcription.is_final]
        assert len(final_results) >= 1
        assert final_results[-1].transcription.text == "done"

    def test_process_stream_handles_engine_error(self, context):
        """process_stream should emit empty error transcription with detected_language='unknown' if engine throws."""

        class FailingEngine(TranscriptionEngine):
            def feed_chunk(self, audio_data: bytes) -> list[TranscriptionSegment]:
                raise RuntimeError("Engine exploded")

            def finalize(self) -> list[TranscriptionSegment]:
                return []

            def reset(self) -> None:
                pass

        service = TranscriptionService(engine=FailingEngine())

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 50, session_id="s1", sequence_number=0, is_final=False),
        ]

        results = list(service.process_stream(iter(chunks), context))

        # Should get an error result with empty text and detected_language="unknown"
        assert len(results) == 1
        assert results[0].HasField("transcription")
        assert results[0].transcription.is_final is True
        assert results[0].transcription.text == ""
        assert results[0].transcription.detected_language == "unknown"

    def test_default_engine_is_stub(self):
        """TranscriptionService without engine should use StubTranscriptionEngine."""
        service = TranscriptionService()
        assert isinstance(service.engine, StubTranscriptionEngine)

    def test_engine_property(self):
        """engine property should return the configured engine."""
        engine = StubTranscriptionEngine(partial_interval=10)
        service = TranscriptionService(engine=engine)
        assert service.engine is engine

    def test_shutdown(self):
        """shutdown() should not raise."""
        service = TranscriptionService()
        service.shutdown()  # Should not raise


class TestTranscriptionServiceRegistration:
    """Tests for TranscriptionService registration in ServiceRegistry."""

    def test_register_in_service_registry(self):
        """TranscriptionService should be registerable as 'transcription_service'."""
        from infrastructure.service_registry import ServiceRegistry

        registry = ServiceRegistry()
        service = TranscriptionService()
        registry.register("transcription_service", service)

        assert registry.transcription_service is service
        assert registry.get("transcription_service") is service

    def test_servicer_delegates_to_transcription_service(self, ):
        """AIServiceServicer.StreamAudio should delegate to registered transcription_service."""
        from infrastructure.service_registry import ServiceRegistry
        from ai_servicer import AIServiceServicer

        engine = StubTranscriptionEngine(partial_interval=1)
        service = TranscriptionService(engine=engine)

        registry = ServiceRegistry()
        registry.register("transcription_service", service)

        servicer = AIServiceServicer(registry)
        context = MagicMock(spec=grpc.ServicerContext)
        context.is_active.return_value = True

        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="s1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x01" * 100, session_id="s1", sequence_number=1, is_final=True),
        ]

        results = list(servicer.StreamAudio(iter(chunks), context))

        # Should have transcription results (not the old stub behavior)
        transcription_results = [r for r in results if r.HasField("transcription")]
        assert len(transcription_results) >= 1

        # Should have a final transcription
        final_results = [
            r for r in transcription_results if r.transcription.is_final
        ]
        assert len(final_results) >= 1
