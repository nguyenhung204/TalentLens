"""Per-call decode-parameter hygiene for WhisperCppBackend (job 008, F1 + F2).

pywhispercpp keeps ``_params`` on the model between calls ("overrides remain
active for future calls") and every realtime stream shares one model. These
tests use a fake model that emulates that persistence plus a fake
``_pywhispercpp`` module, so they run without whisper.cpp.
"""

from __future__ import annotations

import enum
import logging
import sys
import types
from typing import Any

import numpy as np
import pytest

from audio.transcription.engines.whisper_cpp import WhisperCppBackend

AUDIO = np.zeros(16_000, dtype=np.float32)


class _Strategy(enum.Enum):
    WHISPER_SAMPLING_GREEDY = 0
    WHISPER_SAMPLING_BEAM_SEARCH = 1


@pytest.fixture()
def fake_pw(monkeypatch: pytest.MonkeyPatch) -> types.ModuleType:
    mod = types.ModuleType("_pywhispercpp")
    mod.whisper_sampling_strategy = _Strategy  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "_pywhispercpp", mod)
    return mod


class _Params(types.SimpleNamespace):
    """Stands in for whisper_full_params: attributes persist across calls."""


class FakeModel:
    """Mimics ``pywhispercpp.model.Model``: kwargs are setattr'd onto ``_params``."""

    def __init__(self, reject: set[str] | None = None) -> None:
        self._params = _Params(
            strategy=_Strategy.WHISPER_SAMPLING_GREEDY,
            beam_search=types.SimpleNamespace(beam_size=-1),
            initial_prompt=None,
            audio_ctx=0,
            max_tokens=0,
            carry_initial_prompt=False,
        )
        self.calls: list[dict[str, Any]] = []
        self.seen: list[_Params] = []  # snapshot of params AT decode time
        self._reject = reject or set()

    def transcribe(self, audio, extract_probability: bool = False, **params):
        bad = self._reject & set(params)
        if bad:
            raise TypeError(f"unexpected keyword {sorted(bad)}")
        self.calls.append(dict(params))
        for key, value in params.items():
            if key == "beam_search" and isinstance(value, dict):
                self._params.beam_search = types.SimpleNamespace(**value)
            elif key == "initial_prompt" and value is None:
                raise TypeError("initial_prompt=None is rejected by whisper_full_params")
            else:
                setattr(self._params, key, value)
        self.seen.append(types.SimpleNamespace(**vars(self._params)))
        return []

    def auto_detect_language(self, audio):  # pragma: no cover - language is forced
        return ("vi", 1.0), {"vi": 1.0}


def _call(backend: WhisperCppBackend, **kw: Any) -> None:
    kw.setdefault("language", "vi")
    backend.transcribe(AUDIO, **kw)


# ---------------------------------------------------------------- AC-U1 (a)
def test_final_with_beam_runs_beam_search_and_partial_stays_greedy(fake_pw) -> None:
    model = FakeModel()
    backend = WhisperCppBackend(model, device="cpu")

    _call(backend, beam_size=2, priority="final")
    assert model.seen[-1].strategy is _Strategy.WHISPER_SAMPLING_BEAM_SEARCH
    assert model.seen[-1].beam_search.beam_size == 2

    _call(backend, beam_size=1, priority="partial")
    assert model.seen[-1].strategy is _Strategy.WHISPER_SAMPLING_GREEDY

    # and back: a final after a partial must switch to beam again (no stickiness)
    _call(backend, beam_size=5, priority="final")
    assert model.seen[-1].strategy is _Strategy.WHISPER_SAMPLING_BEAM_SEARCH
    assert model.seen[-1].beam_search.beam_size == 5


# ---------------------------------------------------------------- AC-U1 (b)
def test_prompt_does_not_leak_into_the_next_call(fake_pw) -> None:
    model = FakeModel()
    backend = WhisperCppBackend(model, device="cpu")

    _call(backend, initial_prompt="X")
    assert model.seen[-1].initial_prompt == "X"

    _call(backend, initial_prompt="")
    assert model.seen[-1].initial_prompt == ""
    _call(backend)  # prompt not passed at all
    assert model.seen[-1].initial_prompt == ""


# ---------------------------------------------------------------- AC-U1 (c)
def test_audio_ctx_and_max_tokens_are_assigned_on_every_call(fake_pw) -> None:
    model = FakeModel()
    backend = WhisperCppBackend(model, device="cpu")

    _call(backend, priority="partial", audio_ctx=384, max_tokens=70)
    assert (model.seen[-1].audio_ctx, model.seen[-1].max_tokens) == (384, 70)

    _call(backend, priority="final")  # defaults must reset, not inherit 384/70
    assert (model.seen[-1].audio_ctx, model.seen[-1].max_tokens) == (0, 0)
    for call in model.calls:
        assert "audio_ctx" in call and "max_tokens" in call
        assert call["carry_initial_prompt"] is False


# ---------------------------------------------------------------- AC-U1 (d)
def test_initial_prompt_is_never_none(fake_pw) -> None:
    model = FakeModel()
    backend = WhisperCppBackend(model, device="cpu")
    _call(backend, initial_prompt=None)
    _call(backend, initial_prompt="")
    _call(backend, initial_prompt="Keywords: Docker.")
    assert [c["initial_prompt"] for c in model.calls] == ["", "", "Keywords: Docker."]
    assert all(isinstance(c["initial_prompt"], str) for c in model.calls)


# ---------------------------------------------------------------- AC-U1 (e)
def test_typeerror_fallback_that_drops_strategy_logs_a_warning(fake_pw, caplog) -> None:
    # An older pywhispercpp that rejects the newer keys outright.
    model = FakeModel(reject={"strategy"})
    backend = WhisperCppBackend(model, device="cpu")
    with caplog.at_level(logging.WARNING):
        _call(backend, beam_size=2, priority="final")
    messages = " ".join(r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING)
    assert "strategy" in messages
    assert model.calls, "decode must still run after the fallback"


def test_typeerror_fallback_keeps_strategy_when_only_thresholds_are_rejected(fake_pw) -> None:
    model = FakeModel(reject={"entropy_thold"})
    backend = WhisperCppBackend(model, device="cpu")
    _call(backend, beam_size=2, priority="final")
    assert model.seen[-1].strategy is _Strategy.WHISPER_SAMPLING_BEAM_SEARCH


# ------------------------------------------------- hotword prompt across streams
def test_second_stream_without_hotwords_does_not_inherit_previous_prompt(fake_pw) -> None:
    """Two consecutive sessions share one model (see whisper.py create_stream_engine)."""
    from audio.transcription import WhisperTranscriptionEngine
    from audio.transcription.engines import whisper_cpp as wc

    model = FakeModel()
    backend = WhisperCppBackend(model, device="cpu")

    parent = WhisperTranscriptionEngine.__new__(WhisperTranscriptionEngine)
    # Build through the public ctor but without loading weights.
    WhisperTranscriptionEngine.__init__(parent, model_name="tiny")
    parent._model = backend
    parent._loaded = True
    parent._device = "cuda"
    parent._vad = None

    def decode(hotwords: list[str]) -> str:
        stream = parent.create_stream_engine()
        stream._vad = None
        stream.set_language_hint("vi")
        stream.set_hotwords(hotwords)
        kwargs = stream._transcribe_kwargs("vi", is_final=True)
        backend.transcribe(AUDIO, priority=wc.PRIORITY_FINAL, **kwargs)
        return model.seen[-1].initial_prompt

    first = decode(["Docker", "Kubernetes"])
    assert "Docker" in first
    second = decode([])  # a different session: no hotwords at all
    assert second == "", f"prompt leaked from the previous session: {second!r}"
