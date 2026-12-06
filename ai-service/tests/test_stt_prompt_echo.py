"""F9 (job 008): a hypothesis that replays the decode's own prompt is never emitted.

The old filter only matched a ``Keywords:`` prefix, which the P2 prompt no longer
has. The new filter works on the prompt content (``is_prompt_echo``) and is fed
the prompt of the very decode that produced the text.
"""

from __future__ import annotations

import dataclasses
import logging
import types
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest

from audio.transcription import WhisperTranscriptionEngine
from audio.transcription.config import build_initial_prompt
from audio.transcription.engines import whisper_segmenter as seg_mod
from audio.transcription.hypothesis import is_degenerate_hypothesis

SR = 16_000
LOUD_1S = b"\x00\x40" * SR
SILENT_1S = b"\x00\x00" * SR
HOTWORDS = ["Frontend", "React", "API"]
PROMPT = build_initial_prompt("vi", HOTWORDS)
TECH_PROMPT = build_initial_prompt("vi", ["React", "TypeScript", "Node.js"])
REAL = "không nên sử dụng important nhiều vì nó sẽ khó debug"

FILTERED = [
    PROMPT,
    "debug, deploy, fix bug, important, frontend, backend.",
    "unit test, merge, commit, refactor, framework, component, production",
    "Frontend, React, API, debug, deploy, và",
    "Keywords: Frontend, React, API.",
]
KEPT = [
    ("Em dùng Docker để deploy lên production", PROMPT),
    ("Phần frontend em viết bằng React và TypeScript, còn backend dùng Node.js.", PROMPT),
    ("Không nên sử dụng important nhiều vì nó sẽ khó debug, khó gỡ lỗi.", PROMPT),
    ("React, TypeScript, Node.js", TECH_PROMPT),
    ("frontend và backend", PROMPT),
]


@pytest.mark.parametrize("text", FILTERED)
def test_echo_of_the_prompt_is_filtered(text: str) -> None:
    assert is_degenerate_hypothesis(text, prompt=PROMPT) is True


@pytest.mark.parametrize(("text", "prompt"), KEPT)
def test_real_answers_with_a_few_prompt_terms_are_kept(text: str, prompt: str) -> None:
    assert is_degenerate_hypothesis(text, prompt=prompt) is False


def test_without_a_prompt_the_filter_is_off() -> None:
    text = "debug, deploy, fix bug, important, frontend, backend."
    assert is_degenerate_hypothesis(text, prompt="") is False
    # the new parameter must not change what the old callers get
    assert is_degenerate_hypothesis(text) is False
    assert is_degenerate_hypothesis(PROMPT) is False


def test_five_token_floor_and_coverage_boundary() -> None:
    from audio.transcription.hypothesis import is_prompt_echo

    assert is_prompt_echo("debug deploy cache server", PROMPT) is False  # 4 tokens
    assert is_prompt_echo("debug deploy cache server log", PROMPT) is True  # 5/5
    assert is_prompt_echo("debug deploy cache server xin", PROMPT) is True  # 4/5 = 0.8
    assert is_prompt_echo("debug deploy cache xin chào", PROMPT) is False  # 3/5 = 0.6
    assert is_prompt_echo("", PROMPT) is False
    assert is_prompt_echo("debug deploy cache server log", "") is False


# ------------------------------------------------------------------ engine
class _Clock:
    def __init__(self) -> None:
        self.t = 100.0

    def monotonic(self) -> float:
        self.t += 1.0
        return self.t


def _seg(text: str):
    return types.SimpleNamespace(
        text=text, start=0.0, end=1.0, avg_logprob=-0.2, no_speech_prob=0.0
    )


def _engine(monkeypatch, replies, hotwords=HOTWORDS):
    """Real ``_run_whisper`` over a fake model.

    ``replies`` is consumed per decode call; an item is a list of segment texts or
    a callable ``prompt -> list`` (so a reply can replay the prompt it was given).
    The fake model records the ``initial_prompt`` it received.
    """
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    monkeypatch.delenv("STT_PARTIAL_AUDIO_CTX", raising=False)
    engine = WhisperTranscriptionEngine(model_name="tiny")
    engine._config = dataclasses.replace(
        engine._config,
        partial_window_seconds=16.0,
        partial_interval_seconds=0.5,
        trailing_silence_seconds=1.5,
        vad_filter=False,
    )
    engine._energy = type(engine._energy)(engine._config)
    model = MagicMock()
    model.busy_for_partial.return_value = False
    sent: list[str] = []
    script = list(replies)
    last = {"v": [""]}

    def transcribe(audio, *, priority=0, **kwargs):
        sent.append(kwargs["initial_prompt"])
        if script:
            last["v"] = script.pop(0)
        texts = last["v"](kwargs["initial_prompt"]) if callable(last["v"]) else last["v"]
        info = types.SimpleNamespace(language="vi", language_probability=0.99)
        return [_seg(t) for t in texts], info

    model.transcribe.side_effect = transcribe
    engine._model = model
    engine._loaded = True
    engine._device = "cuda"
    engine._vad = None
    engine.set_input_format("pcm")
    engine.set_language_hint("vi")
    engine.set_hotwords(hotwords)
    monkeypatch.setattr(seg_mod, "time", types.SimpleNamespace(monotonic=_Clock().monotonic))
    return engine, sent


def _partials(segs):
    return [s.text for s in segs if not s.is_final]


def _finals(segs):
    return [s.text for s in segs if s.is_final]


def test_partial_that_replays_the_stream_prompt_is_not_emitted(monkeypatch) -> None:
    engine, sent = _engine(monkeypatch, [lambda p: [p]])
    out = engine.feed_chunk(LOUD_1S * 2)
    out += engine.feed_chunk(LOUD_1S)
    assert sent and all(p == PROMPT for p in sent)
    assert _partials(out) == []
    assert engine._current_hypothesis == ""


def test_final_that_replays_the_prompt_falls_back_to_the_emitted_partial(
    monkeypatch, caplog
) -> None:
    engine, _ = _engine(monkeypatch, [[REAL], lambda p: [p]])
    out = engine.feed_chunk(LOUD_1S * 2)
    assert _partials(out) == [REAL]
    with caplog.at_level(logging.INFO):
        out = engine.feed_chunk(SILENT_1S * 2)
    assert _finals(out) == [REAL]
    assert "final_rejected_partial_fallback" in caplog.text
    echo_lines = [
        r.getMessage() for r in caplog.records if "prompt_echo_rejected" in r.getMessage()
    ]
    assert echo_lines
    assert all("debug" not in line for line in echo_lines)  # no transcript text


def test_stream_without_hotwords_is_not_filtered(monkeypatch) -> None:
    terms = "debug, deploy, fix bug, important, frontend, backend."
    engine, sent = _engine(monkeypatch, [[terms]], hotwords=[])
    out = engine.feed_chunk(LOUD_1S * 2)
    assert sent == [""]
    assert _partials(out) == [terms]


def test_echo_spanning_two_short_segments_is_caught_on_the_joined_text(monkeypatch) -> None:
    # each segment has < 5 tokens, so only the check on the joined result catches it
    engine, _ = _engine(
        monkeypatch, [["debug, deploy, fix bug", "important, frontend, backend"]]
    )
    out = engine.feed_chunk(LOUD_1S * 2)
    assert _partials(out) == []


def test_offline_answer_that_replays_the_prompt_returns_empty(monkeypatch, tmp_path) -> None:
    from audit.rich_media import offline_answer_stt as mod

    seen: dict[str, object] = {}

    class Backend:
        def transcribe(self, speech, **kw):
            seen["prompt"] = kw.get("initial_prompt")
            return [types.SimpleNamespace(text=seen["prompt"])], None

    monkeypatch.setattr(mod, "get_offline_whisper_backend", lambda name=None: Backend())
    monkeypatch.setattr(mod, "_load_wav_f32", lambda p: np.full(SR, 0.1, dtype=np.float32))
    monkeypatch.setattr(mod, "_vad_trim", lambda a: a)
    wav: Path = tmp_path / "a.wav"
    wav.write_bytes(b"")
    assert mod.transcribe_answer_offline(wav, language="vi", hotwords=HOTWORDS) == ""
    assert seen["prompt"] == PROMPT
