"""Final-first scheduling for the shared whisper.cpp decoder + shared model reuse."""

from __future__ import annotations

import threading
import time
from unittest.mock import MagicMock

import numpy as np
import pytest

from audio.transcription.engines.whisper_cpp import (
    InferenceBusy,
    WhisperCppBackend,
)


def _raw_model(text: str = "hello") -> MagicMock:
    raw = MagicMock()
    raw.transcribe.return_value = [MagicMock(text=text, t0=0, t1=50, probability=0.9)]
    return raw


AUDIO = np.zeros(16_000, dtype=np.float32)


def test_uncontended_partial_runs_like_before():
    """Single session: a partial decodes normally (behaviour unchanged)."""
    raw = _raw_model()
    backend = WhisperCppBackend(raw, infer_lock=threading.Lock(), device="cpu")

    segments, _ = backend.transcribe(AUDIO, language="en", priority="partial")

    assert [s.text for s in segments] == ["hello"]
    raw.transcribe.assert_called_once()


def test_partial_skipped_while_decoder_busy():
    """Contention: a partial never waits for another session's decode."""
    lock = threading.Lock()
    raw = _raw_model()
    backend = WhisperCppBackend(raw, infer_lock=lock, device="cpu")

    lock.acquire()
    try:
        assert backend.busy_for_partial() is True
        started = time.monotonic()
        with pytest.raises(InferenceBusy):
            backend.transcribe(AUDIO, language="en", priority="partial")
        assert time.monotonic() - started < 0.5
    finally:
        lock.release()
    raw.transcribe.assert_not_called()


def test_partial_yields_to_waiting_final_and_final_runs_next():
    """While a final waits for the decoder, new partials back off; the final
    gets the decoder as soon as it is released."""
    lock = threading.Lock()
    raw = _raw_model("final text")
    result_value = raw.transcribe.return_value

    def slow_final(*_a, **_k):
        # The final holds the decoder long enough for the partial to observe it
        # (previously an incidental slow import under the lock did this).
        time.sleep(0.05)
        return result_value

    raw.transcribe.side_effect = slow_final
    final_backend = WhisperCppBackend(raw, infer_lock=lock, device="cpu")
    # A second session's engine shares the same lock (same gate).
    partial_backend = WhisperCppBackend(_raw_model("partial"), infer_lock=lock, device="cpu")

    lock.acquire()  # someone else is decoding
    result: dict[str, list] = {}

    def run_final() -> None:
        segments, _ = final_backend.transcribe(AUDIO, language="en", priority="final")
        result["final"] = [s.text for s in segments]

    worker = threading.Thread(target=run_final)
    worker.start()
    deadline = time.monotonic() + 2.0
    while final_backend._gate.finals_waiting == 0 and time.monotonic() < deadline:
        time.sleep(0.005)
    assert final_backend._gate.finals_waiting == 1

    # The decoder frees up, but a final is queued: the partial must not grab it.
    lock.release()
    with pytest.raises(InferenceBusy):
        partial_backend.transcribe(AUDIO, language="en", priority="partial")

    worker.join(timeout=2.0)
    assert result["final"] == ["final text"]
    assert final_backend._gate.finals_waiting == 0
    # Gate drained: partials run again.
    segments, _ = partial_backend.transcribe(AUDIO, language="en", priority="partial")
    assert [s.text for s in segments] == ["partial"]


def test_context_pool_serves_parallel_sessions():
    """K=2 contexts: a partial proceeds on the free context while one is busy."""
    first, second = _raw_model("ctx0"), _raw_model("ctx1")
    backend = WhisperCppBackend(
        first,
        infer_lock=threading.Lock(),
        device="cpu",
        extra_models=[second],
    )
    assert backend.context_count == 2

    backend.infer_lock.acquire()  # context 0 busy
    try:
        segments, _ = backend.transcribe(AUDIO, language="en", priority="partial")
    finally:
        backend.infer_lock.release()
    assert [s.text for s in segments] == ["ctx1"]
    first.transcribe.assert_not_called()


def test_stream_engine_adopts_model_loaded_after_copy(monkeypatch):
    """Streams opened before preload finished must reuse the loaded model,
    not load a second copy of the weights."""
    from audio.transcription import WhisperTranscriptionEngine

    loads: list[int] = []
    shared = MagicMock(name="backend")

    def fake_load(self) -> None:
        loads.append(1)
        self._loader.model = shared
        self._loader.loaded = True
        self._model = shared
        self._loaded = True

    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", fake_load)
    parent = WhisperTranscriptionEngine(model_name="tiny")
    stream = parent.create_stream_engine()  # copied while still unloaded
    assert stream._loaded is False

    parent.ensure_loaded()  # the preload finishing
    stream.ensure_loaded()

    assert loads == [1]
    assert stream._loaded is True
    assert stream._model is shared


def test_failed_load_is_not_retried_on_every_chunk(monkeypatch):
    """A failed load backs off instead of re-running on each audio chunk."""
    from audio.transcription import WhisperTranscriptionEngine

    attempts: list[int] = []
    monkeypatch.setattr(
        WhisperTranscriptionEngine,
        "_try_load_model",
        lambda self: attempts.append(1),
    )
    engine = WhisperTranscriptionEngine(model_name="tiny")
    for _ in range(5):
        engine.feed_chunk(b"\x00" * 3200)
    engine.finalize()

    assert attempts == [1]
    assert engine._loader.load_failures == 1
    assert engine._loader.retry_allowed() is False
