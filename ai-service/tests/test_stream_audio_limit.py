"""STT_MAX_STREAMS admission for StreamAudio (default 0 = unlimited)."""

from __future__ import annotations

from unittest.mock import MagicMock

import grpc
import pytest

import ai_service_pb2 as pb2
import ai_servicer as servicer_module
from ai_servicer import AIServiceServicer
from servicer_support.stream_limit import StreamSlotLimiter, stt_max_streams


class _Aborted(Exception):
    pass


def _context() -> MagicMock:
    ctx = MagicMock()
    ctx.is_active.return_value = True
    ctx.invocation_metadata.return_value = []

    def abort(code, details):
        raise _Aborted(code, details)

    ctx.abort.side_effect = abort
    return ctx


@pytest.fixture
def make_servicer(monkeypatch):
    def factory(limit: str | None):
        if limit is None:
            monkeypatch.delenv("STT_MAX_STREAMS", raising=False)
        else:
            monkeypatch.setenv("STT_MAX_STREAMS", limit)

        def fake_iter(**kwargs):
            for _chunk in kwargs["request_iterator"]:
                yield pb2.AudioResult(flow_control=pb2.FlowControlSignal(signal=pb2.READY))

        monkeypatch.setattr(servicer_module, "iter_stream_audio", fake_iter)
        registry = MagicMock()
        registry.llm_service = None
        return AIServiceServicer(registry)

    return factory


def test_env_parsing(monkeypatch):
    monkeypatch.delenv("STT_MAX_STREAMS", raising=False)
    assert stt_max_streams() == 0
    monkeypatch.setenv("STT_MAX_STREAMS", "34")
    assert stt_max_streams() == 34
    monkeypatch.setenv("STT_MAX_STREAMS", "bogus")
    assert stt_max_streams() == 0


def test_limiter_counts_and_refuses():
    limiter = StreamSlotLimiter(2)
    assert limiter.try_acquire() and limiter.try_acquire()
    assert limiter.try_acquire() is False
    limiter.release()
    assert limiter.try_acquire() is True
    unlimited = StreamSlotLimiter(0)
    assert all(unlimited.try_acquire() for _ in range(100))


def test_stream_over_limit_aborts_resource_exhausted(make_servicer):
    servicer = make_servicer("1")
    first = servicer.StreamAudio(iter([pb2.AudioChunk(data=b"x")] * 3), _context())
    next(first)  # first stream holds the only slot

    with pytest.raises(_Aborted) as exc:
        list(servicer.StreamAudio(iter([pb2.AudioChunk(data=b"y")]), _context()))
    assert exc.value.args[0] == grpc.StatusCode.RESOURCE_EXHAUSTED

    list(first)  # first stream ends -> slot released in finally
    assert servicer._stream_slots.active == 0
    assert list(servicer.StreamAudio(iter([pb2.AudioChunk(data=b"z")]), _context()))


def test_slot_released_when_stream_raises(make_servicer, monkeypatch):
    servicer = make_servicer("1")

    def boom(**_kwargs):
        raise RuntimeError("stt crashed")
        yield  # pragma: no cover

    monkeypatch.setattr(servicer_module, "iter_stream_audio", boom)
    with pytest.raises(RuntimeError):
        list(servicer.StreamAudio(iter([]), _context()))
    assert servicer._stream_slots.active == 0


def test_slot_released_when_client_cancels(make_servicer):
    servicer = make_servicer("1")
    stream = servicer.StreamAudio(iter([pb2.AudioChunk(data=b"x")] * 5), _context())
    next(stream)
    stream.close()  # gRPC closes the generator on cancel
    assert servicer._stream_slots.active == 0


def test_default_unlimited(make_servicer):
    servicer = make_servicer(None)
    streams = [
        servicer.StreamAudio(iter([pb2.AudioChunk(data=b"x")] * 2), _context())
        for _ in range(50)
    ]
    for s in streams:
        next(s)
    assert servicer._stream_slots.active == 50


def test_thread_budget_reports_env_and_defaults(monkeypatch):
    import server

    for name in ("GRPC_MAX_CONCURRENT_RPCS", "STT_MAX_STREAMS", "TTS_MAX_CONCURRENCY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("GRPC_MAX_WORKERS", raising=False)
    assert server.default_max_workers() == 64  # code default unchanged

    monkeypatch.setenv("GRPC_MAX_WORKERS", "96")
    monkeypatch.setenv("STT_MAX_STREAMS", "34")
    monkeypatch.setenv("TTS_MAX_CONCURRENCY", "3")
    workers = server.default_max_workers()
    budget = server.log_thread_budget(workers)
    assert budget["grpc_workers"] == 96
    assert budget["max_concurrent_rpcs"] == 96
    assert budget["stt_max_streams"] == 34
    assert budget["tts_max_concurrency"] == 3
