"""Job 008 round 2: partial-stability state must not outlive its utterance.

Covers the two review findings on ``whisper_segmenter``: an empty partial must
drop the partial that is being held, and the early exit that discards a
speech-less utterance buffer must reset the partial state like every other exit.
"""

from __future__ import annotations

import dataclasses
import types
from unittest.mock import MagicMock

import pytest

from audio.transcription import WhisperTranscriptionEngine
from audio.transcription.engines import whisper_segmenter as seg_mod

SR = 16_000
LOUD_1S = b"\x00\x40" * SR
SILENT_1S = b"\x00\x00" * SR
REAL = "không nên sử dụng important nhiều vì nó sẽ khó debug"
GHOST = "Hẹn gặp lại mọi người vào tuần sau nhé"


class _Clock:
    def __init__(self) -> None:
        self.t = 100.0

    def monotonic(self) -> float:
        self.t += 1.0
        return self.t


def _engine(monkeypatch, partials):
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    monkeypatch.delenv("STT_PARTIAL_AUDIO_CTX", raising=False)
    engine = WhisperTranscriptionEngine(model_name="tiny")
    engine._config = dataclasses.replace(
        engine._config,
        partial_window_seconds=16.0,
        partial_interval_seconds=0.5,
        trailing_silence_seconds=1.5,
    )
    engine._energy = type(engine._energy)(engine._config)
    engine._model = MagicMock()
    engine._model.busy_for_partial.return_value = False
    engine._loaded = True
    engine._device = "cuda"
    engine._vad = None
    engine.set_input_format("pcm")
    engine.set_language_hint("vi")
    monkeypatch.setattr(seg_mod, "time", types.SimpleNamespace(monotonic=_Clock().monotonic))
    queue = list(partials)
    last = {"v": ""}

    def fake_run(pcm_data: bytes, *, is_final: bool = False):
        if is_final:
            return ""
        if queue:
            last["v"] = queue.pop(0)
        return last["v"]

    monkeypatch.setattr(engine, "_run_whisper", fake_run)
    return engine


def _partials(segments) -> list[str]:
    return [s.text for s in segments if not s.is_final]


def test_empty_partial_after_a_hold_clears_the_held_text(monkeypatch) -> None:
    engine = _engine(monkeypatch, [REAL, GHOST, "", GHOST])
    assert _partials(engine.feed_chunk(LOUD_1S * 2)) == [REAL]
    assert _partials(engine.feed_chunk(LOUD_1S)) == []  # GHOST held
    assert engine._held_partial == GHOST
    assert _partials(engine.feed_chunk(LOUD_1S)) == []  # empty decode
    assert engine._held_partial == ""
    # the repeated ghost is a first sighting again: held, not emitted
    assert _partials(engine.feed_chunk(LOUD_1S)) == []


def test_discarding_a_speechless_utterance_resets_partial_state(monkeypatch) -> None:
    engine = _engine(monkeypatch, [REAL])
    assert _partials(engine.feed_chunk(LOUD_1S * 2)) == [REAL]
    assert engine._partial_emitted and engine._emitted_partial == REAL
    # the audio that follows holds no speech: the buffer is dropped (early exit)
    engine._audio_buffer.clear()
    engine._bytes_since_transcribe = 0
    engine.feed_chunk(SILENT_1S * 3)
    assert engine._audio_buffer == bytearray()
    assert engine._partial_emitted is False
    assert engine._emitted_partial == ""
    assert engine._held_partial == ""
    assert engine._current_hypothesis == ""


@pytest.mark.parametrize("method", ["reset", "finalize"])
def test_other_exits_still_reset(monkeypatch, method) -> None:
    engine = _engine(monkeypatch, [REAL])
    engine.feed_chunk(LOUD_1S * 2)
    getattr(engine, method)()
    assert engine._partial_emitted is False
    assert engine._emitted_partial == ""
    assert engine._current_hypothesis == ""
