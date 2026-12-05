"""Capacity knobs for realtime STT: partial budget, audio_ctx, shared Silero.

All knobs default to off; these tests pin both the off (unchanged) behaviour
and the on behaviour the student-30 profile relies on.
"""

from __future__ import annotations

import threading
from unittest.mock import MagicMock

import numpy as np
import pytest

from audio.transcription import WhisperTranscriptionEngine
from audio.transcription.engines import partial_budget as pb
from audio.transcription.engines.partial_budget import PartialBudget
from audio.transcription.engines.whisper_cpp import WhisperCppBackend
from audio.transcription.vad import silero

LOUD_PCM_3S = b"\x00\x40" * 48_000


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture(autouse=True)
def _isolated_budget(monkeypatch):
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    monkeypatch.delenv("STT_PARTIAL_AUDIO_CTX", raising=False)
    pb.reset_partial_budget_for_tests(PartialBudget(0.0))
    yield
    pb.reset_partial_budget_for_tests(None)


def _fake_model(text: str = "xin chào") -> MagicMock:
    segment = MagicMock()
    segment.text = text
    segment.no_speech_prob = 0.1
    segment.avg_logprob = -0.2
    info = MagicMock()
    info.language = "vi"
    info.language_probability = 0.9
    info.all_language_probs = None
    model = MagicMock()
    model.busy_for_partial.return_value = False
    model.transcribe.side_effect = lambda *a, **k: (iter([segment]), info)
    return model


def _engine(model: MagicMock) -> WhisperTranscriptionEngine:
    engine = WhisperTranscriptionEngine(model_name="tiny")
    engine._model = model
    engine._loaded = True
    engine._device = "cuda"
    vad = MagicMock()
    vad.last_max_prob = 0.95
    vad.trim_speech.side_effect = lambda audio: np.asarray(audio, dtype=np.float32).reshape(-1)
    engine._vad = vad
    engine.set_language_hint("vi")
    return engine


# --- PartialBudget unit -----------------------------------------------------


def test_budget_disabled_always_allows():
    budget = PartialBudget(0.0)
    assert budget.enabled is False
    assert all(budget.allow(1, 0.9) for _ in range(50))
    assert budget.effective_interval(0.9) == 0.9


def test_budget_fair_share_interval_scales_with_speakers():
    clock = _Clock()
    budget = PartialBudget(8.0, clock=clock)
    for key in range(16):
        budget.note_speaking(key)
    # 16 speakers / 8 per second => each speaker gets one partial per 2 s.
    assert budget.effective_interval(0.9) == pytest.approx(2.0)

    assert budget.allow(0, 0.9) is True
    clock.now += 1.0
    assert budget.allow(0, 0.9) is False  # inside its 2 s share
    clock.now += 1.0
    assert budget.allow(0, 0.9) is True


def test_budget_never_below_configured_interval():
    clock = _Clock()
    budget = PartialBudget(8.0, clock=clock)
    assert budget.allow(1, 0.9) is True
    clock.now += 0.5
    assert budget.allow(1, 0.9) is False  # single speaker: configured 0.9 s wins
    clock.now += 0.5
    assert budget.allow(1, 0.9) is True


def test_budget_prunes_silent_and_released_streams():
    clock = _Clock()
    budget = PartialBudget(8.0, clock=clock)
    budget.note_speaking(1)
    budget.note_speaking(2)
    assert budget.active_speakers() == 2
    budget.release(1)
    assert budget.active_speakers() == 1
    clock.now += pb.ACTIVE_SPEAKER_WINDOW_SECONDS + 0.1
    assert budget.active_speakers() == 0


def test_budget_thread_safe_under_parallel_streams():
    budget = PartialBudget(8.0)
    errors: list[BaseException] = []

    def run(key: int) -> None:
        try:
            for _ in range(200):
                budget.note_speaking(key)
                budget.allow(key, 0.9)
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=run, args=(k,)) for k in range(16)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert budget.active_speakers() == 16


# --- Engine integration -----------------------------------------------------


def test_engine_partial_runs_when_budget_disabled():
    model = _fake_model()
    engine = _engine(model)
    segments = engine.feed_chunk(LOUD_PCM_3S)
    assert [s.is_final for s in segments] == [False]
    model.transcribe.assert_called_once()
    # INV2: audio_ctx is sent on every call; 0 = full context when disabled.
    assert model.transcribe.call_args.kwargs["audio_ctx"] == 0


def test_engine_budget_denied_partial_keeps_byte_counter():
    budget = MagicMock()
    budget.enabled = True
    budget.allow.return_value = False
    pb.reset_partial_budget_for_tests(budget)
    model = _fake_model()
    engine = _engine(model)

    segments = engine.feed_chunk(LOUD_PCM_3S)

    assert segments == []
    model.transcribe.assert_not_called()
    assert engine._bytes_since_transcribe == len(LOUD_PCM_3S)
    budget.note_speaking.assert_called_with(engine._stream_key)

    # Budget frees up: the very next chunk decodes without needing a new interval.
    budget.allow.return_value = True
    segments = engine.feed_chunk(b"\x00\x40" * 1600)
    assert [s.is_final for s in segments] == [False]
    model.transcribe.assert_called_once()


def test_engine_busy_skipped_partial_keeps_byte_counter():
    from audio.transcription.engines.whisper_cpp import InferenceBusy

    model = _fake_model()
    model.transcribe.side_effect = InferenceBusy("busy")
    engine = _engine(model)

    assert engine.feed_chunk(LOUD_PCM_3S) == []
    assert engine._bytes_since_transcribe == len(LOUD_PCM_3S)


def test_engine_final_never_consults_budget():
    budget = MagicMock()
    budget.enabled = True
    budget.allow.return_value = False
    pb.reset_partial_budget_for_tests(budget)
    model = _fake_model("xin chào bạn")
    engine = _engine(model)
    engine.feed_chunk(LOUD_PCM_3S)  # partial denied

    result = engine.finalize()

    assert result and result[0].is_final is True
    assert result[0].text == "xin chào bạn"
    assert model.transcribe.call_args.kwargs["priority"] == "final"
    budget.release.assert_called_with(engine._stream_key)


def test_stream_engines_get_distinct_budget_keys():
    parent = WhisperTranscriptionEngine(model_name="tiny")
    a, b = parent.create_stream_engine(), parent.create_stream_engine()
    assert len({parent._stream_key, a._stream_key, b._stream_key}) == 3


def test_audio_ctx_only_for_partials_and_reset_for_finals(monkeypatch):
    monkeypatch.setenv("STT_PARTIAL_AUDIO_CTX", "384")
    model = _fake_model("xin chào bạn")
    engine = _engine(model)

    engine.feed_chunk(LOUD_PCM_3S)
    assert model.transcribe.call_args.kwargs["audio_ctx"] == 384
    engine.finalize()
    # pywhispercpp keeps params between calls -> finals must reset to 0.
    assert model.transcribe.call_args.kwargs["audio_ctx"] == 0


def test_backend_drops_audio_ctx_when_binding_rejects_it():
    raw = MagicMock()
    calls: list[dict] = []

    def transcribe(_audio, **kwargs):
        calls.append(kwargs)
        if "audio_ctx" in kwargs:
            raise TypeError("unexpected keyword audio_ctx")
        return [MagicMock(text="ok", t0=0, t1=10, probability=0.9)]

    raw.transcribe.side_effect = transcribe
    backend = WhisperCppBackend(raw, infer_lock=threading.Lock(), device="cpu")
    segments, _ = backend.transcribe(
        np.zeros(16_000, dtype=np.float32), language="vi", priority="partial", audio_ctx=384
    )
    assert [s.text for s in segments] == ["ok"]
    assert "audio_ctx" in calls[0] and "audio_ctx" not in calls[-1]


# --- Shared Silero session --------------------------------------------------


class _FakeOrtSession:
    """Echoes a per-call speech prob and advances state by +1 per window."""

    def __init__(self) -> None:
        self.calls = 0

    def get_inputs(self):
        return [_named("input"), _named("state"), _named("sr")]

    def get_outputs(self):
        return [_named("output"), _named("stateN")]

    def run(self, _outputs, feeds):
        self.calls += 1
        state = feeds["state"]
        prob = 0.9 if float(np.abs(feeds["input"]).max()) > 0.05 else 0.01
        return [np.array([[prob]], dtype=np.float32), state + 1.0]


def _named(name: str):
    obj = MagicMock()
    obj.name = name
    return obj


def test_silero_instances_share_one_ort_session(tmp_path, monkeypatch):
    model = tmp_path / "silero_vad.onnx"
    model.write_bytes(b"fake")
    created: list[object] = []

    fake_ort = MagicMock()

    def make_session(path, sess_options=None, providers=None):
        session = _FakeOrtSession()
        created.append(session)
        return session

    fake_ort.InferenceSession.side_effect = make_session
    monkeypatch.setitem(__import__("sys").modules, "onnxruntime", fake_ort)
    silero.reset_shared_sessions_for_tests()
    try:
        vads = [silero.SileroVadOnnx(model_path=model) for _ in range(5)]
        assert all(v.available for v in vads)
        assert len(created) == 1
        assert len({id(v._session) for v in vads}) == 1
    finally:
        silero.reset_shared_sessions_for_tests()


def test_silero_shared_session_keeps_state_per_stream(tmp_path, monkeypatch):
    """Two streams interleaving on one session never mix LSTM state/context."""
    model = tmp_path / "silero_vad.onnx"
    model.write_bytes(b"fake")
    fake_ort = MagicMock()
    fake_ort.InferenceSession.side_effect = lambda *a, **k: _FakeOrtSession()
    monkeypatch.setitem(__import__("sys").modules, "onnxruntime", fake_ort)
    silero.reset_shared_sessions_for_tests()
    try:
        a = silero.SileroVadOnnx(model_path=model, threshold=0.5)
        b = silero.SileroVadOnnx(model_path=model, threshold=0.5)
        loud = np.full(silero.WINDOW_SAMPLES * 4, 0.3, dtype=np.float32)
        quiet = np.zeros(silero.WINDOW_SAMPLES * 2, dtype=np.float32)

        errors: list[BaseException] = []

        def run(vad, audio):
            try:
                for _ in range(20):
                    vad.speech_timestamps(audio)
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        ta = threading.Thread(target=run, args=(a, loud))
        tb = threading.Thread(target=run, args=(b, quiet))
        ta.start(), tb.start()
        ta.join(), tb.join()

        assert errors == []
        assert a._session is b._session
        # State advanced exactly once per window of *its own* stream.
        assert float(a._state.reshape(-1)[0]) == pytest.approx(20 * 4)
        assert float(b._state.reshape(-1)[0]) == pytest.approx(20 * 2)
        assert float(np.abs(a._context).max()) > 0.05
        assert float(np.abs(b._context).max()) == 0.0
        assert a.last_max_prob == pytest.approx(0.9)
        assert b.last_max_prob == pytest.approx(0.01)
        a.reset_state()
        assert a._state is None and b._state is not None
    finally:
        silero.reset_shared_sessions_for_tests()


def test_silero_missing_model_is_retried_by_new_streams(tmp_path, monkeypatch):
    model = tmp_path / "silero_vad.onnx"
    fake_ort = MagicMock()
    fake_ort.InferenceSession.side_effect = lambda *a, **k: _FakeOrtSession()
    monkeypatch.setitem(__import__("sys").modules, "onnxruntime", fake_ort)
    silero.reset_shared_sessions_for_tests()
    try:
        assert silero.SileroVadOnnx(model_path=model).available is False
        model.write_bytes(b"fake")
        assert silero.SileroVadOnnx(model_path=model).available is True
    finally:
        silero.reset_shared_sessions_for_tests()
