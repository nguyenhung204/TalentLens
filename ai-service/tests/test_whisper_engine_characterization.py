"""Characterization tests for WhisperTranscriptionEngine before its module split.

Pins behaviour not covered elsewhere: the legacy import alias and patch target,
stream-engine copies, language-lock deferral, forced commit at
max_utterance_seconds, cadence metrics lifecycle and decode kwargs.
"""

from __future__ import annotations

import dataclasses
import sys
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from audio.transcription import WhisperTranscriptionEngine  # noqa: E402

LOUD_PCM_1S = b"\x00\x40" * 16_000


@pytest.fixture(autouse=True)
def _no_model_load(monkeypatch):
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)


def _segment(text: str, start: float = 0.0, end: float = 1.0) -> MagicMock:
    return MagicMock(text=text, no_speech_prob=0.1, avg_logprob=-0.2, start=start, end=end)


def _engine_with_model(segments_factory, *, language="en", probability=0.9):
    engine = WhisperTranscriptionEngine(model_name="tiny")
    info = MagicMock(language=language, language_probability=probability, all_language_probs=None)
    model = MagicMock()
    model.busy_for_partial.return_value = False
    model.transcribe.side_effect = lambda *a, **k: (iter(segments_factory()), info)
    engine._model = model
    engine._loaded = True
    engine._device = "cuda"
    vad = MagicMock()
    vad.last_max_prob = 0.95
    vad.trim_speech.side_effect = lambda audio: np.asarray(audio, dtype=np.float32)
    engine._vad = vad
    return engine, model


def test_legacy_alias_module_is_the_implementation_and_patch_target():
    import audio.transcription.engines.whisper as implementation
    import audio.transcription.whisper_engine as legacy

    assert legacy is implementation
    assert legacy.WhisperTranscriptionEngine is WhisperTranscriptionEngine
    # Tests patch the decoder through the legacy alias; the name must live here.
    assert hasattr(legacy, "IncrementalContainerDecoder")


def test_create_stream_engine_starts_clean_and_shares_the_model():
    parent, model = _engine_with_model(lambda: [_segment("hello there friend")])
    parent.set_hotwords(["Kafka", "Redis"])
    parent.set_language_hint("vi")
    parent._audio_buffer.extend(b"\x01\x02")
    parent._transcript_parts.append("old")
    parent.last_cadence_metrics = {"x": 1}

    child = parent.create_stream_engine()

    assert child is not parent
    assert child._model is model
    assert child._audio_buffer == bytearray() and child._audio_buffer is not parent._audio_buffer
    assert child._transcript_parts == [] and child._transcript_parts is not parent._transcript_parts
    assert child._language_hint is None and child._locked_language is None
    assert child._hotwords == parent._hotwords and child._hotwords is not parent._hotwords
    assert child._stream_key != parent._stream_key
    assert child._format is None and child._decoder is None
    assert child._last_transcribe_time == -1e9
    assert child.last_cadence_metrics is None
    # Parent keeps its own state.
    assert parent._transcript_parts == ["old"]


def test_low_confidence_detection_defers_language_lock():
    engine, model = _engine_with_model(lambda: [_segment("hello there")], probability=0.6)
    engine._config = dataclasses.replace(engine._config, force_language=False)

    text = engine._run_whisper(LOUD_PCM_1S * 2, is_final=True)

    assert engine._locked_language is None
    assert text == "hello there"
    assert model.transcribe.call_count == 1


def test_confident_detection_locks_and_resets_prompt_cache():
    engine, _ = _engine_with_model(lambda: [_segment("hello there")], probability=0.9)
    engine._config = dataclasses.replace(engine._config, force_language=False)
    engine._cached_initial_prompt = "stale"

    engine._run_whisper(LOUD_PCM_1S * 2, is_final=False)

    assert engine._locked_language == "en"
    # Recomputed lazily on next decode; the stale prompt was dropped.
    assert engine._cached_initial_prompt != "stale"


def test_forced_commit_at_max_utterance_seconds():
    engine, model = _engine_with_model(lambda: [_segment("a long continuous answer here")])
    engine._config = dataclasses.replace(engine._config, max_utterance_seconds=3.0)

    segments = engine.feed_chunk(LOUD_PCM_1S * 4)

    assert [s.is_final for s in segments] == [True]
    assert segments[0].text == "a long continuous answer here"
    assert len(engine._audio_buffer) == 0
    assert model.transcribe.call_args.kwargs["priority"] == "final"


def test_finalize_returns_cadence_and_reset_clears_it():
    engine, _ = _engine_with_model(
        lambda: [_segment("first part", 0.0, 0.8), _segment("second part", 1.0, 1.9)]
    )
    engine._audio_buffer.extend(LOUD_PCM_1S * 2)

    segments = engine.finalize()

    assert len(segments) == 1
    assert segments[0].text == "first part second part"
    assert isinstance(segments[0].cadence, dict)
    assert engine.last_cadence_metrics == segments[0].cadence
    # finalize resets stream state but keeps the metrics for StreamAudio.
    assert engine._transcript_parts == []
    engine.reset()
    assert engine.last_cadence_metrics is None


def test_cadence_is_none_without_timing_segments():
    engine, _ = _engine_with_model(lambda: [])
    assert engine._finalize_cadence_metrics() is None
    assert engine.last_cadence_metrics is None


def test_transcribe_kwargs_partial_greedy_final_beam_and_cached_prompt():
    engine = WhisperTranscriptionEngine(model_name="tiny")
    engine.set_hotwords(["Kubernetes"])
    partial = engine._transcribe_kwargs("en", is_final=False)
    final = engine._transcribe_kwargs("en", is_final=True)

    assert partial["beam_size"] == 1
    assert final["beam_size"] == max(1, engine._config.beam_size)
    assert partial["condition_on_previous_text"] is False
    assert partial["temperature"] == 0.0
    assert partial["initial_prompt"] is final["initial_prompt"]
    assert "Kubernetes" in partial["initial_prompt"]


def test_append_deduplicated_strips_overlap_case_and_punctuation():
    engine = WhisperTranscriptionEngine(model_name="tiny")
    engine._append_deduplicated("I built the payment API.")
    engine._append_deduplicated("payment api, then scaled it")
    engine._append_deduplicated("then scaled it")
    assert engine._transcript_parts == ["I built the payment API.", "then scaled it"]


def test_resolve_supported_language_prefers_best_supported_prob():
    info = MagicMock(language="pt", all_language_probs=[("pt", 0.8), ("en", 0.15), ("vi", 0.05)])
    assert WhisperTranscriptionEngine._resolve_supported_language(info) == "en"
    assert WhisperTranscriptionEngine._resolve_supported_language(MagicMock(language="vi")) == "vi"
