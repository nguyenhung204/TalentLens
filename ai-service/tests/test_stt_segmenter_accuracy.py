"""Partial/final segmentation accuracy rules (job 008: F3 window + stability gate,
F4 final never overridden by a truncated partial)."""

from __future__ import annotations

import dataclasses
import types
from unittest.mock import MagicMock

import numpy as np
import pytest

from audio.transcription import WhisperTranscriptionEngine
from audio.transcription.engines import whisper_segmenter as seg_mod

SR = 16_000
LOUD_1S = b"\x00\x40" * SR  # constant 16384 -> RMS far above every gate
SILENT_1S = b"\x00\x00" * SR

PARTIAL_A = "không nên sử dụng important nhiều vì nó sẽ khó debug"
PARTIAL_B = "Hẹn gặp lại mọi người vào tuần sau nhé"


@pytest.fixture(autouse=True)
def _no_model_load(monkeypatch):
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    monkeypatch.delenv("STT_PARTIAL_AUDIO_CTX", raising=False)
    monkeypatch.delenv("STT_PARTIAL_RATE", raising=False)


class Clock:
    """Fake monotonic clock: every read advances 1 s so partial cadence is due."""

    def __init__(self) -> None:
        self.t = 100.0

    def monotonic(self) -> float:
        self.t += 1.0
        return self.t


def make_engine(monkeypatch, scripted, final="", **cfg_overrides):
    """Engine whose ``_run_whisper`` is scripted.

    ``scripted``: list of partial hypotheses consumed in order (the last one
    repeats), or a callable ``(pcm, is_final) -> str``. ``final`` is returned
    for every final decode when ``scripted`` is a list.
    Returns (engine, calls) where calls records (pcm_seconds, is_final).
    """
    engine = WhisperTranscriptionEngine(model_name="tiny")
    base_cfg = dict(partial_window_seconds=16.0, partial_interval_seconds=0.5, trailing_silence_seconds=1.5)
    base_cfg.update(cfg_overrides)
    engine._config = dataclasses.replace(engine._config, **base_cfg)
    engine._energy = type(engine._energy)(engine._config)
    engine._model = MagicMock()
    engine._model.busy_for_partial.return_value = False
    engine._loaded = True
    engine._device = "cuda"
    engine._vad = None
    engine.set_input_format("pcm")
    engine.set_language_hint("vi")
    clock = Clock()
    monkeypatch.setattr(seg_mod, "time", types.SimpleNamespace(monotonic=clock.monotonic))

    calls: list[tuple[float, bool]] = []
    queue = list(scripted) if not callable(scripted) else None

    last = {"v": ""}

    def fake_run(pcm_data: bytes, *, is_final: bool = False):
        calls.append((len(pcm_data) / (SR * 2), is_final))
        if queue is None:
            return scripted(pcm_data, is_final)
        if is_final:
            return final
        if queue:
            last["v"] = queue.pop(0)
        return last["v"]

    monkeypatch.setattr(engine, "_run_whisper", fake_run)
    return engine, calls


def feed(engine, seconds: float, chunk: bytes = LOUD_1S):
    out = []
    # Feed in 1 s pieces so the fake clock advances between partial checks.
    whole = int(seconds)
    for _ in range(whole):
        out += engine.feed_chunk(chunk)
    rest = seconds - whole
    if rest > 1e-6:
        out += engine.feed_chunk(chunk[: int(rest * SR) * 2])
    return out


# ---------------------------------------------------------------- AC-U2 (a)
def test_partial_window_covers_whole_utterance_when_ctx_is_off(monkeypatch) -> None:
    engine, calls = make_engine(monkeypatch, lambda pcm, fin: "")
    feed(engine, 10)
    partial_secs = [s for s, fin in calls if not fin]
    assert partial_secs, "a partial decode must have run"
    assert max(partial_secs) == pytest.approx(10.0, abs=0.1)  # whole buffer, not 6 s


def test_partial_window_is_capped_by_audio_ctx(monkeypatch) -> None:
    monkeypatch.setenv("STT_PARTIAL_AUDIO_CTX", "384")
    engine, calls = make_engine(monkeypatch, lambda pcm, fin: "")
    feed(engine, 10)
    partial_secs = [s for s, fin in calls if not fin]
    assert partial_secs
    assert max(partial_secs) <= 384 * 0.02 - 0.5 + 0.01  # 7.18 s
    assert max(partial_secs) > 6.5  # but still longer than the old 6 s window


# ---------------------------------------------------------------- AC-U2 (b)
def test_unstable_partial_is_held_then_released_when_confirmed(monkeypatch) -> None:
    engine, _ = make_engine(monkeypatch, [PARTIAL_A, PARTIAL_B, PARTIAL_B])
    first = feed(engine, 2)
    assert [s.text for s in first if not s.is_final] == [PARTIAL_A]
    assert engine._current_hypothesis == PARTIAL_A

    second = feed(engine, 1)  # ghost-like rewrite: Jaccard ~ 0 -> held
    assert [s for s in second if not s.is_final] == []
    assert engine._current_hypothesis == PARTIAL_A  # unchanged
    assert engine._held_partial == PARTIAL_B

    third = feed(engine, 1)  # same text again (Jaccard >= 0.5) -> a real change
    assert [s.text for s in third if not s.is_final] == [PARTIAL_B]
    assert engine._current_hypothesis == PARTIAL_B
    assert engine._held_partial == ""


def test_growing_partial_is_never_held(monkeypatch) -> None:
    grow = ["em dùng docker", "em dùng docker để deploy", "em dùng docker để deploy lên kubernetes"]
    engine, _ = make_engine(monkeypatch, grow)
    texts = [s.text for s in feed(engine, 2) + feed(engine, 1) + feed(engine, 1) if not s.is_final]
    assert texts == grow


# ---------------------------------------------------------------- AC-U2 (c)
def test_first_partial_needs_at_least_1_2_seconds_of_audio(monkeypatch) -> None:
    engine, _ = make_engine(monkeypatch, ["xin chào các bạn nhé"])
    short = feed(engine, 1.0)  # 1.0 s < 1.2 s: nothing is emitted
    assert [s for s in short if not s.is_final] == []
    assert engine._current_hypothesis == ""
    longer = feed(engine, 1.0)  # 2.0 s buffered: the first partial may go out
    assert [s.text for s in longer if not s.is_final] == ["xin chào các bạn nhé"]


# ---------------------------------------------------------------- AC-U2 (d) F4
FINAL_FULL = "ở công ty cũ em dùng Spring và react native app"
PARTIAL_TAIL = "dùng Spring Boot và React Native"


def _run_utterance(monkeypatch, window: float):
    engine, calls = make_engine(
        monkeypatch, [PARTIAL_TAIL], final=FINAL_FULL,
        partial_window_seconds=window, max_utterance_seconds=16.0,
    )
    emitted = engine.feed_chunk(LOUD_1S * 9)  # one partial (window may cut the head)
    finals = engine.feed_chunk(SILENT_1S) + engine.feed_chunk(SILENT_1S)
    return engine, emitted, [s for s in finals if s.is_final], calls


def test_final_beats_a_truncated_partial(monkeypatch) -> None:
    # 6 s window over 9 s of speech: the partial misses the head of the utterance.
    engine, _, finals, _ = _run_utterance(monkeypatch, window=6.0)
    assert [f.text for f in finals] == [FINAL_FULL]
    assert engine._partial_covers_utterance is False


def test_partial_covering_the_utterance_keeps_prefer_stable_partial(monkeypatch) -> None:
    from audio.transcription.hypothesis import prefer_stable_partial

    expected = prefer_stable_partial(PARTIAL_TAIL, FINAL_FULL)
    engine, _, finals, _ = _run_utterance(monkeypatch, window=16.0)
    assert [f.text for f in finals] == [expected]


def test_empty_final_falls_back_to_partial_and_logs(monkeypatch, caplog) -> None:
    import logging

    engine, _ = make_engine(monkeypatch, [PARTIAL_A], final="")
    engine.feed_chunk(LOUD_1S * 2)  # one partial: PARTIAL_A
    with caplog.at_level(logging.INFO):
        finals = engine.feed_chunk(SILENT_1S) + engine.feed_chunk(SILENT_1S)
    assert [f.text for f in finals if f.is_final] == [PARTIAL_A]
    assert any("final_rejected_partial_fallback" in r.getMessage() for r in caplog.records)


# ---------------------------------------------------------------- AC-U2 (f)
def test_new_state_resets_after_commit_and_reset(monkeypatch) -> None:
    engine, _ = make_engine(monkeypatch, [PARTIAL_A, PARTIAL_B], final="câu cuối cùng của tôi")
    feed(engine, 2)
    feed(engine, 1)  # PARTIAL_B is held
    assert engine._held_partial
    engine.feed_chunk(SILENT_1S)
    engine.feed_chunk(SILENT_1S)  # final commit
    assert engine._held_partial == ""
    assert engine._partial_covers_utterance is False
    assert engine._current_hypothesis == ""
    assert engine._partial_emitted is False

    engine._held_partial = "x"
    engine._partial_emitted = True
    engine._partial_covers_utterance = True
    engine.reset()
    assert (engine._held_partial, engine._partial_emitted, engine._partial_covers_utterance) == ("", False, False)
