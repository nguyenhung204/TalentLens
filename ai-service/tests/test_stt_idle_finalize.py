"""R4-G: server-side idle endpointing — a pending utterance is committed when
the client stops sending chunks, without changing the regular-chunk path."""

from __future__ import annotations

import os
import sys
import threading
from unittest.mock import MagicMock, patch

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "generated", "python"))

from audio.transcription import StreamConfig, WhisperTranscriptionEngine  # noqa: E402
from audio.transcription.idle_source import IDLE, IdleAwareChunks  # noqa: E402


def _speech(seconds: float, rms: float = 3000.0) -> bytes:
    t = np.arange(int(seconds * 16000)) / 16000
    tone = np.sin(2 * np.pi * 170 * t) + 0.5 * np.sin(2 * np.pi * 340 * t)
    tone *= 0.6 + 0.4 * np.sin(2 * np.pi * 3 * t)
    tone *= rms / np.sqrt(np.mean(tone**2))
    return tone.astype(np.int16).tobytes()


def _silence(seconds: float) -> bytes:
    return np.zeros(int(seconds * 16000), dtype=np.int16).tobytes()


def _engine(monkeypatch, text: str = "Em làm backend năm năm", **cfg) -> WhisperTranscriptionEngine:
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    engine = WhisperTranscriptionEngine(
        model_name="tiny",
        # No partials: the only way to a final is endpointing.
        config=StreamConfig(partial_interval_seconds=0, **cfg),
    )
    info = MagicMock(language="vi", language_probability=0.95, all_language_probs=[])
    segment = MagicMock(text=text, no_speech_prob=0.0, avg_logprob=-0.2, start=0.0, end=1.0)
    model = MagicMock()
    model.transcribe.side_effect = lambda *a, **k: (iter([segment]), info)
    engine._model = model
    engine._loaded = True
    engine._device = "cuda"
    vad = MagicMock(last_max_prob=0.95)
    vad.trim_speech.side_effect = lambda audio: np.asarray(audio, dtype=np.float32).reshape(-1)
    engine._vad = vad
    engine.set_language_hint("vi")
    engine.set_input_format("pcm")
    return engine


class _AutoClock:
    """Fake monotonic clock: every read advances by ``step`` seconds."""

    def __init__(self, step: float) -> None:
        self.now = 0.0
        self.step = step

    def __call__(self) -> float:
        self.now += self.step
        return self.now


# ── engine ────────────────────────────────────────────────────────────────


def test_pending_speech_without_trailing_silence_stays_open(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    segments = []
    for _ in range(6):  # 1.2 s of speech in 200 ms chunks, then the uplink stops
        segments += engine.feed_chunk(_speech(0.2))
    assert not [s for s in segments if s.is_final]


def test_idle_finalize_commits_pending_utterance(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    for _ in range(6):
        engine.feed_chunk(_speech(0.2))

    finals = engine.finalize_idle_utterance()

    assert [s.text for s in finals if s.is_final] == ["Em làm backend năm năm"]
    # Buffer is consumed and the stream stays usable for the next utterance.
    assert engine.finalize_idle_utterance() == []
    later = engine.feed_chunk(_speech(1.2)) + engine.feed_chunk(_silence(1.6))
    assert [s.is_final for s in later] == [True]


def test_idle_finalize_is_a_noop_without_pending_speech(monkeypatch) -> None:
    engine = _engine(monkeypatch)
    assert engine.finalize_idle_utterance() == []  # empty buffer
    engine.feed_chunk(_silence(1.0))
    assert engine.finalize_idle_utterance() == []  # silence / room tone only
    engine._model.transcribe.assert_not_called()


def test_idle_threshold_comes_from_admin_setting() -> None:
    assert StreamConfig().idle_finalize_seconds == 1.8
    fake_cfg = MagicMock()
    fake_cfg.getfloat.side_effect = lambda key, default=0.0: default
    fake_cfg.getbool.side_effect = lambda key, default=False: default
    fake_cfg.getint.side_effect = lambda key, default=0: (
        1500 if key == "stt.idle_finalize_ms" else default
    )
    with patch("infrastructure.settings.cfg", fake_cfg):
        assert StreamConfig.from_db().idle_finalize_seconds == 1.5
    fake_cfg.getint.side_effect = lambda key, default=0: (
        0 if key == "stt.idle_finalize_ms" else default
    )
    with patch("infrastructure.settings.cfg", fake_cfg):
        assert StreamConfig.from_db().idle_finalize_seconds == 0.0


# ── chunk source (fake clock) ─────────────────────────────────────────────


def test_gap_in_uplink_yields_idle_once() -> None:
    release = threading.Event()

    def uplink():
        yield "c1"
        release.wait(5)
        yield "c2"

    out = []
    source = IdleAwareChunks(uplink(), 1.8, clock=_AutoClock(0.5), poll_seconds=0.001)
    for item in source:
        out.append(item)
        if item is IDLE:
            release.set()
    assert out == ["c1", IDLE, "c2"]


def test_regular_chunks_never_yield_idle() -> None:
    chunks = [f"c{i}" for i in range(200)]
    # Each clock read advances 10 ms: far below the 1.8 s threshold per gap.
    source = IdleAwareChunks(iter(chunks), 1.8, clock=_AutoClock(0.01), poll_seconds=0.001)
    assert list(source) == chunks


def test_uplink_errors_reach_the_consumer() -> None:
    def broken():
        yield "c1"
        raise RuntimeError("rpc reset")

    source = IdleAwareChunks(broken(), 1.8, poll_seconds=0.001)
    seen = []
    try:
        for item in source:
            seen.append(item)
    except RuntimeError as exc:
        assert str(exc) == "rpc reset"
    else:  # pragma: no cover
        raise AssertionError("pump error was swallowed")
    assert seen == ["c1"]


# ── stream loop ───────────────────────────────────────────────────────────


def test_process_stream_emits_final_when_client_stops_sending(monkeypatch) -> None:
    import ai_service_pb2 as pb2
    from audio.transcription import TranscriptionService

    engine = _engine(monkeypatch, idle_finalize_seconds=0.05)
    monkeypatch.setattr(engine, "create_stream_engine", lambda: engine)
    service = TranscriptionService(engine=engine)
    ctx = MagicMock()
    ctx.is_active.return_value = True
    resume = threading.Event()

    def uplink():
        yield pb2.AudioChunk(data=_speech(1.2), session_id="s", sequence_number=1)
        # Client stalls (network blip / throttled tab) without closing the answer.
        resume.wait(5)
        yield pb2.AudioChunk(data=b"", session_id="s", sequence_number=2, is_final=True)

    finals_before_close = []
    for result in service.process_stream(uplink(), ctx, language_hint="vi", input_format="pcm"):
        tr = result.transcription
        if tr.is_final and not resume.is_set():
            finals_before_close.append(tr.text)
            resume.set()
    assert finals_before_close == ["Em làm backend năm năm"]


def test_process_stream_without_idle_setting_keeps_plain_iteration(monkeypatch) -> None:
    from audio.transcription import TranscriptionService

    engine = _engine(monkeypatch, idle_finalize_seconds=0)
    source = iter([])
    assert TranscriptionService._with_idle_finalize(source, engine) is source
