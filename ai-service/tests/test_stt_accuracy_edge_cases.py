"""Edge cases for the job-008 STT accuracy changes (tester round 1).

Covers what the builder's tests leave open: sessions without usable hotwords,
hostile hotword lists, a ghost partial that is held when the final is empty or
arrives, reset in the middle of an utterance, two streams sharing one model with
and without hotwords, the partial token cap, final-first priority at gate level
and the settings migration.
"""

from __future__ import annotations

import dataclasses
import enum
import logging
import re
import sys
import threading
import types
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import numpy as np
import pytest

from audio.transcription import WhisperTranscriptionEngine
from audio.transcription.config import (
    MAX_STT_HOTWORDS,
    SPOKEN_TECH_TERMS,
    StreamConfig,
    build_initial_prompt,
    clean_prompt_hotwords,
)
from audio.transcription.engines import whisper_cpp as wc
from audio.transcription.engines import whisper_segmenter as seg_mod
from audio.transcription.engines.whisper_cpp import WhisperCppBackend, _InferenceGate

SR = 16_000
LOUD_1S = b"\x00\x40" * SR
SILENT_1S = b"\x00\x00" * SR
AUDIO = np.zeros(SR, dtype=np.float32)

REAL = "không nên sử dụng important nhiều vì nó sẽ khó debug"
GHOST = "Hẹn gặp lại mọi người vào tuần sau nhé"
GHOST_2 = "Các bạn nhớ đăng ký kênh để xem thêm video"


@pytest.fixture(autouse=True)
def _no_model_load(monkeypatch):
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    monkeypatch.delenv("STT_PARTIAL_AUDIO_CTX", raising=False)
    monkeypatch.delenv("STT_PARTIAL_RATE", raising=False)


class _Clock:
    def __init__(self) -> None:
        self.t = 100.0

    def monotonic(self) -> float:
        self.t += 1.0
        return self.t


def _engine(monkeypatch, partials: list[str], final: str = "", **cfg: Any):
    """Engine with a scripted ``_run_whisper`` (last partial repeats)."""
    engine = WhisperTranscriptionEngine(model_name="tiny")
    base = dict(partial_window_seconds=16.0, partial_interval_seconds=0.5, trailing_silence_seconds=1.5)
    base.update(cfg)
    engine._config = dataclasses.replace(engine._config, **base)
    engine._energy = type(engine._energy)(engine._config)
    engine._model = MagicMock()
    engine._model.busy_for_partial.return_value = False
    engine._loaded = True
    engine._device = "cuda"
    engine._vad = None
    engine.set_input_format("pcm")
    engine.set_language_hint("vi")
    clock = _Clock()
    monkeypatch.setattr(seg_mod, "time", types.SimpleNamespace(monotonic=clock.monotonic))
    queue = list(partials)
    state = {"last": "", "final": final}

    def fake_run(pcm_data: bytes, *, is_final: bool = False):
        if is_final:
            return state["final"]
        if queue:
            state["last"] = queue.pop(0)
        return state["last"]

    monkeypatch.setattr(engine, "_run_whisper", fake_run)
    return engine, queue, state


def _partials(segments) -> list[str]:
    return [s.text for s in segments if not s.is_final]


def _finals(segments) -> list[str]:
    return [s.text for s in segments if s.is_final]


def _end_utterance(engine) -> list:
    # One 2 s silent chunk: the utterance ends at once, with no partial decode in
    # between (a scripted partial would otherwise repeat during the silence).
    return engine.feed_chunk(SILENT_1S * 2)


# ----------------------------------------------------------------- hotwords
@pytest.mark.parametrize("hotwords", [None, [], [""], ["   ", "\t", "\n"], ["PV", "CV"], ["x" * 41]])
def test_session_without_usable_hotwords_has_no_prompt(hotwords) -> None:
    assert build_initial_prompt("vi", hotwords) == ""


def test_two_hundred_hotwords_are_capped_and_prompt_stays_bounded() -> None:
    many = [f"Framework{i}" for i in range(200)]
    kept = clean_prompt_hotwords(many)
    assert kept == many[:MAX_STT_HOTWORDS]
    prompt = build_initial_prompt("vi", many)
    parts = [p.strip() for p in prompt.rstrip(".").split(",")]
    assert len(parts) == MAX_STT_HOTWORDS + len(SPOKEN_TECH_TERMS)
    # every entry is <= 40 chars (normalize_hotwords), so the prompt is bounded
    assert len(prompt) <= (MAX_STT_HOTWORDS + len(SPOKEN_TECH_TERMS)) * 42


def test_overlong_and_multiword_hotwords_do_not_reach_the_prompt() -> None:
    prompt = build_initial_prompt("vi", ["A" * 5000, "Công ty Cổ phần Công nghệ ABC", "Docker"])
    assert prompt.startswith("Docker, ")
    assert "AAAA" not in prompt and "Cổ phần" not in prompt


def test_junk_before_the_cap_does_not_starve_real_hotwords() -> None:
    junk = ["PV", "CV"] * 20 + ["Industrial University Ho Chi"] * 3
    assert clean_prompt_hotwords(junk + ["Docker", "Redis"]) == ["Docker", "Redis"]


def test_engine_stream_without_hotwords_sends_empty_prompt_for_partial_and_final() -> None:
    engine = WhisperTranscriptionEngine(model_name="tiny")
    engine.set_language_hint("vi")
    engine.set_hotwords(["  ", "PV"])
    for is_final in (False, True):
        assert engine._transcribe_kwargs("vi", is_final=is_final, audio_seconds=3.0)["initial_prompt"] == ""


# ------------------------------------------------- per-call decode parameters
def test_partial_token_cap_scales_with_audio_and_final_has_none() -> None:
    engine = WhisperTranscriptionEngine(model_name="tiny")
    engine.set_language_hint("vi")
    partial = engine._transcribe_kwargs("vi", is_final=False, audio_seconds=6.0)
    final = engine._transcribe_kwargs("vi", is_final=True, audio_seconds=6.0)
    assert partial["max_tokens"] == 80  # int(6.0 * 10) + 20
    assert final["max_tokens"] == 0
    assert partial["beam_size"] == 1
    assert final["beam_size"] == max(1, engine._config.beam_size)


class _Strategy(enum.Enum):
    WHISPER_SAMPLING_GREEDY = 0
    WHISPER_SAMPLING_BEAM_SEARCH = 1


class _PersistingModel:
    """pywhispercpp-like: every kwarg sticks on ``_params`` until overwritten."""

    def __init__(self) -> None:
        self._params = types.SimpleNamespace()
        self.seen: list[types.SimpleNamespace] = []

    def transcribe(self, audio, extract_probability: bool = False, **params):
        for key, value in params.items():
            setattr(self._params, key, value)
        self.seen.append(types.SimpleNamespace(**vars(self._params)))
        return []


def test_interleaved_streams_with_and_without_hotwords_never_share_params(monkeypatch) -> None:
    mod = types.ModuleType("_pywhispercpp")
    mod.whisper_sampling_strategy = _Strategy  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "_pywhispercpp", mod)
    model = _PersistingModel()
    backend = WhisperCppBackend(model, device="cpu")
    parent = WhisperTranscriptionEngine(model_name="tiny")
    parent._model = backend
    parent._loaded = True
    parent._device = "cuda"
    parent._vad = None

    def stream(hotwords):
        s = parent.create_stream_engine()
        s._vad = None
        s.set_language_hint("vi")
        s.set_hotwords(hotwords)
        return s

    with_hw, without_hw = stream(["Docker", "Kubernetes"]), stream([])

    def decode(s, *, is_final: bool, seconds: float):
        kwargs = s._transcribe_kwargs("vi", is_final=is_final, audio_seconds=seconds)
        backend.transcribe(AUDIO, priority=wc.PRIORITY_FINAL if is_final else wc.PRIORITY_PARTIAL, **kwargs)
        return model.seen[-1]

    order = [
        (with_hw, False, 4.0), (without_hw, False, 2.0), (with_hw, True, 5.0),
        (without_hw, False, 3.0), (without_hw, True, 3.5), (with_hw, False, 1.5),
    ]
    for s, is_final, seconds in order:
        seen = decode(s, is_final=is_final, seconds=seconds)
        if s is with_hw:
            assert seen.initial_prompt.startswith("Docker, Kubernetes, ")
        else:
            assert seen.initial_prompt == ""
        if is_final:
            assert seen.strategy is _Strategy.WHISPER_SAMPLING_BEAM_SEARCH
            assert seen.beam_search["beam_size"] == parent._config.beam_size
            assert (seen.max_tokens, seen.audio_ctx) == (0, 0)
        else:
            assert seen.strategy is _Strategy.WHISPER_SAMPLING_GREEDY
            assert seen.beam_search["beam_size"] == 1
            assert seen.max_tokens == int(seconds * 10) + 20
        assert seen.carry_initial_prompt is False


# ------------------------------------------------------------ stability gate
def test_held_ghost_partial_is_never_committed_when_the_final_is_empty(monkeypatch, caplog) -> None:
    engine, _, _ = _engine(monkeypatch, [REAL, GHOST], final="")
    assert _partials(engine.feed_chunk(LOUD_1S * 2)) == [REAL]
    assert _partials(engine.feed_chunk(LOUD_1S)) == []  # ghost is held
    with caplog.at_level(logging.INFO):
        finals = _finals(_end_utterance(engine))
    assert finals == [REAL]  # fallback is the last EMITTED partial, not the ghost
    assert any("final_rejected_partial_fallback covered=True" in r.getMessage() for r in caplog.records)


def test_held_ghost_partial_is_dropped_when_the_final_arrives(monkeypatch) -> None:
    final = "không nên sử dụng important nhiều vì nó sẽ khó debug khó gỡ lỗi"
    engine, _, _ = _engine(monkeypatch, [REAL, GHOST], final=final)
    out = engine.feed_chunk(LOUD_1S * 2) + engine.feed_chunk(LOUD_1S) + _end_utterance(engine)
    assert GHOST not in [s.text for s in out]
    assert _finals(out) == [final]
    assert engine._confidence_tracker().partials_held == 1


def test_two_different_ghosts_in_a_row_are_both_held_then_real_speech_resumes(monkeypatch) -> None:
    longer = REAL + " khó gỡ lỗi"
    engine, _, _ = _engine(monkeypatch, [REAL, GHOST, GHOST_2, longer])
    assert _partials(engine.feed_chunk(LOUD_1S * 2)) == [REAL]
    assert _partials(engine.feed_chunk(LOUD_1S)) == []
    assert _partials(engine.feed_chunk(LOUD_1S)) == []  # a second, unrelated ghost
    assert engine._current_hypothesis == REAL
    assert _partials(engine.feed_chunk(LOUD_1S)) == [longer]
    assert engine._held_partial == ""


def test_empty_final_after_a_truncated_partial_falls_back_and_logs_not_covered(monkeypatch, caplog) -> None:
    tail = "dùng Spring Boot và React Native"
    engine, _, _ = _engine(monkeypatch, [tail], final="", partial_window_seconds=6.0, max_utterance_seconds=16.0)
    assert _partials(engine.feed_chunk(LOUD_1S * 9)) == [tail]
    with caplog.at_level(logging.INFO):
        finals = _finals(_end_utterance(engine))
    assert finals == [tail]
    assert any("final_rejected_partial_fallback covered=False" in r.getMessage() for r in caplog.records)


def test_empty_final_without_any_partial_emits_nothing(monkeypatch) -> None:
    engine, _, _ = _engine(monkeypatch, [""], final="")
    out = engine.feed_chunk(LOUD_1S * 3) + _end_utterance(engine)
    assert out == []
    assert not engine._audio_buffer


# ---------------------------------------------------- reset in mid-utterance
def test_reset_mid_utterance_forgets_the_emitted_partial_and_the_floor_applies_again(monkeypatch) -> None:
    engine, queue, _ = _engine(monkeypatch, [REAL])
    assert _partials(engine.feed_chunk(LOUD_1S * 2)) == [REAL]
    engine.reset()
    engine.set_input_format("pcm")
    engine.set_language_hint("vi")
    queue[:] = [GHOST_2]  # unrelated to REAL: must NOT be held against the old utterance
    assert _partials(engine.feed_chunk(LOUD_1S)) == []  # 1.0 s < 1.2 s floor again
    assert _partials(engine.feed_chunk(LOUD_1S)) == [GHOST_2]


def test_next_utterance_does_not_compare_against_the_previous_one(monkeypatch) -> None:
    engine, queue, state = _engine(monkeypatch, [REAL], final=REAL)
    engine.feed_chunk(LOUD_1S * 2)
    assert _finals(_end_utterance(engine)) == [REAL]
    queue[:] = ["em dùng docker để đóng gói ứng dụng"]
    state["final"] = "em dùng docker để đóng gói ứng dụng"
    assert _partials(engine.feed_chunk(LOUD_1S * 2)) == ["em dùng docker để đóng gói ứng dụng"]


def test_idle_finalize_resets_partial_state(monkeypatch) -> None:
    engine, _, state = _engine(monkeypatch, [REAL, GHOST], final=REAL)
    engine.feed_chunk(LOUD_1S * 2)
    engine.feed_chunk(LOUD_1S)  # ghost held
    assert _finals(engine.finalize_idle_utterance()) == [REAL]
    assert (engine._held_partial, engine._emitted_partial, engine._partial_emitted) == ("", "", False)


def test_stream_engine_copy_starts_with_clean_partial_state() -> None:
    parent = WhisperTranscriptionEngine(model_name="tiny")
    parent._held_partial, parent._emitted_partial = "x", "y"
    parent._partial_emitted = parent._partial_covers_utterance = True
    stream = parent.create_stream_engine()
    assert (stream._held_partial, stream._emitted_partial) == ("", "")
    assert (stream._partial_emitted, stream._partial_covers_utterance) == (False, False)


# ------------------------------------------------------------ final priority
def test_partial_never_takes_a_free_decoder_while_a_final_waits() -> None:
    """Deterministic (no threads): a queued final blocks partials even if a lock is free."""
    gate = _InferenceGate([threading.Lock()])
    gate._finals_waiting = 1
    assert gate.busy_for_partial() is True
    assert gate.acquire(wc.PRIORITY_PARTIAL) is None
    assert not gate.locks[0].locked()  # the partial did not grab it
    gate._finals_waiting = 0
    slot = gate.acquire(wc.PRIORITY_PARTIAL)
    assert slot == 0
    gate.release(slot)


# ------------------------------------------------------------------ settings
def _migration() -> Path:
    return Path(__file__).resolve().parents[2] / "docker" / "init-db" / "59-stt-accuracy-defaults.sql"


def test_beam_default_is_the_same_in_config_settings_and_migration() -> None:
    from infrastructure.settings import _DEFAULTS

    assert StreamConfig().beam_size == int(_DEFAULTS["stt.beam_size"]) == 5
    sql = _migration()
    if not sql.exists():
        pytest.skip("docker/init-db is not part of this checkout")
    text = sql.read_text(encoding="utf-8")
    assert re.search(r"SET value = '5'\s+WHERE key = 'stt\.beam_size'", text)


def test_migration_only_replaces_the_previous_default() -> None:
    sql = _migration()
    if not sql.exists():
        pytest.skip("docker/init-db is not part of this checkout")
    body = "\n".join(ln for ln in sql.read_text(encoding="utf-8").splitlines() if not ln.lstrip().startswith("--"))
    updates = [s for s in body.split(";") if "UPDATE" in s.upper()]
    assert updates
    for stmt in updates:
        assert re.search(r"WHERE key = '[^']+' AND value = '2'", stmt), stmt
