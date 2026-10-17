"""StreamAudio never leaks assembly temp files and caps the recording size."""

from __future__ import annotations

import os
from unittest.mock import MagicMock

import grpc
import pytest

import ai_service_pb2 as pb2
import audio.recording.stream as stream_module
from audio.recording import (
    MAX_ASSEMBLY_BYTES,
    AudioAssemblerService,
    AudioAssemblyLimitExceeded,
    StreamAudioAssemblerGuard,
    iter_stream_audio,
)


class _Aborted(Exception):
    pass


class _PassThroughSTT:
    """Consumes every chunk (like the real STT) and emits nothing."""

    def __init__(self, fail: bool = False) -> None:
        self._fail = fail

    def process_stream(self, chunks, context, **_kwargs):
        for _chunk in chunks:
            if self._fail:
                raise RuntimeError("stt crashed")
            yield pb2.AudioResult(flow_control=pb2.FlowControlSignal(signal=pb2.READY))


@pytest.fixture(autouse=True)
def _sync(monkeypatch):
    monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "0")


@pytest.fixture
def assembler():
    return AudioAssemblerService(minio_client=MagicMock(), kafka_producer=MagicMock())


@pytest.fixture
def temp_paths(assembler, monkeypatch):
    paths: list[str] = []
    original = assembler.begin_assembly

    def tracking(**kwargs):
        state = original(**kwargs)
        paths.append(state.temp_file_path)
        return state

    monkeypatch.setattr(assembler, "begin_assembly", tracking)
    return paths


def _context() -> MagicMock:
    context = MagicMock()
    context.is_active.return_value = True

    def abort(code, details):
        raise _Aborted(code, details)

    context.abort.side_effect = abort
    return context


def _run(assembler, chunks, *, stt=None, context=None, guard=None):
    return iter_stream_audio(
        request_iterator=iter(chunks),
        context=context or _context(),
        transcription_service=stt or _PassThroughSTT(),
        flow_controller=None,
        audio_assembler=assembler,
        assembly_guard=guard or StreamAudioAssemblerGuard(),
        language_hint="en",
        hotwords=[],
        metadata_question_id="q-1",
        metadata_turn_id="",
        next_turn_id=lambda _sid: "1",
        set_last_turn_scripted=lambda *_a: None,
        stub_stream=lambda *_a: iter(()),
    )


def _chunk(data: bytes) -> pb2.AudioChunk:
    return pb2.AudioChunk(session_id="sess-1", data=data)


def test_ghost_audio_temp_file_removed(assembler, temp_paths):
    results = list(_run(assembler, [_chunk(b"\x00\x01" * 100)]))  # < 10 KB
    assert not any(r.HasField("assembly") for r in results)
    assert temp_paths and not os.path.exists(temp_paths[0])


def test_cancelled_stream_generator_close_removes_temp_file(assembler, temp_paths):
    gen = _run(assembler, [_chunk(b"\x00\x01" * 8000)] * 4)
    next(gen)  # READY
    next(gen)  # first chunk consumed → assembly begun
    gen.close()  # client cancel → GeneratorExit
    assert temp_paths and not os.path.exists(temp_paths[0])


def test_stt_error_removes_temp_file(assembler, temp_paths):
    with pytest.raises(RuntimeError):
        list(_run(assembler, [_chunk(b"\x00\x01" * 8000)], stt=_FailAfterFirst()))
    assert temp_paths and not os.path.exists(temp_paths[0])


class _FailAfterFirst(_PassThroughSTT):
    def process_stream(self, chunks, context, **_kwargs):
        for index, _chunk in enumerate(chunks):
            if index == 0:
                raise RuntimeError("stt crashed")
            yield pb2.AudioResult()


def test_duplicate_assembly_temp_file_removed(assembler, temp_paths):
    guard = StreamAudioAssemblerGuard()
    data = [_chunk(b"\x00\x01" * 8000)]
    first = list(_run(assembler, data, guard=guard))
    second = list(_run(assembler, data, guard=guard))
    assert any(r.HasField("assembly") for r in first)
    assert not any(r.HasField("assembly") for r in second)
    assert len(temp_paths) == 2 and not any(os.path.exists(p) for p in temp_paths)


def test_successful_assembly_still_uploads(assembler, temp_paths):
    results = list(_run(assembler, [_chunk(b"\x00\x01" * 8000)]))
    assert [r for r in results if r.HasField("assembly")]
    assert not os.path.exists(temp_paths[0])  # finish_assembly cleaned up


def test_over_cap_stream_stops_and_aborts(assembler, temp_paths, monkeypatch):
    small_cap = 40_000
    monkeypatch.setattr(stream_module, "MAX_ASSEMBLY_BYTES", small_cap)
    consumed: list[int] = []

    def chunks():
        for index in range(10):
            consumed.append(index)
            yield _chunk(b"\x00\x01" * 8000)  # 16 KB each

    context = _context()
    with pytest.raises(_Aborted) as exc_info:
        list(iter_stream_audio(
            request_iterator=chunks(), context=context,
            transcription_service=_PassThroughSTT(), flow_controller=None,
            audio_assembler=assembler, assembly_guard=StreamAudioAssemblerGuard(),
            language_hint="en", hotwords=[], metadata_question_id="q-1",
            metadata_turn_id="", next_turn_id=lambda _s: "1",
            set_last_turn_scripted=lambda *_a: None, stub_stream=lambda *_a: iter(()),
        ))
    assert exc_info.value.args[0] == grpc.StatusCode.RESOURCE_EXHAUSTED
    assert len(consumed) < 10  # stopped reading the stream
    assert not os.path.exists(temp_paths[0])
    assembler._minio_client.put_object.assert_not_called()


def test_append_chunk_enforces_cap(assembler):
    state = assembler.begin_assembly("s", "q", "u")
    try:
        state.total_bytes_written = MAX_ASSEMBLY_BYTES
        with pytest.raises(AudioAssemblyLimitExceeded):
            assembler.append_chunk(state, b"\x00\x01")
    finally:
        assembler.discard_assembly(state)
    assert not os.path.exists(state.temp_file_path)


def test_cap_is_35_minutes_of_pcm16_mono_16k():
    assert MAX_ASSEMBLY_BYTES == 35 * 60 * 16_000 * 2
