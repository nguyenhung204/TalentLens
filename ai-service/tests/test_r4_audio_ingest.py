"""R4-T2: declared uplink format, answer WAV decoding, incremental decoder.

Covers the CRITICAL "stored answer audio is white noise" bug: WebM/Opus bytes
were wrapped in a WAV header as if they were PCM16.
"""

from __future__ import annotations

import io
import os
import sys
import wave
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "generated", "python"))

from audio.assembler import AudioAssemblerService, AudioAssemblyError  # noqa: E402
from audio.transcription import StreamConfig, WhisperTranscriptionEngine  # noqa: E402
from audio.transcription.decoder import (  # noqa: E402
    IncrementalContainerDecoder,
    decode_container_to_pcm16,
)
from servicer_support.rpc_context import (  # noqa: E402
    decode_stt_hotwords,
    extract_audio_format,
    extract_stt_hotwords,
    parse_audio_format,
)


# ── fixtures ──────────────────────────────────────────────────────────────


def _speech_like(seconds: float, rate: int, amplitude: float = 0.3) -> np.ndarray:
    """Voiced, syllable-modulated harmonic tone: low ZCR, speech-like energy."""
    t = np.arange(int(seconds * rate)) / rate
    tone = np.sin(2 * np.pi * 180 * t) + 0.4 * np.sin(2 * np.pi * 360 * t)
    envelope = 0.55 + 0.45 * np.sin(2 * np.pi * 3.0 * t)
    return (amplitude * tone * envelope / 1.4).astype(np.float32)


def _make_webm_opus(seconds: float = 4.0) -> bytes:
    av = pytest.importorskip("av")
    buf = io.BytesIO()
    container = av.open(buf, "w", format="webm")
    stream = container.add_stream("libopus", rate=48000)
    stream.layout = "mono"
    signal = _speech_like(seconds, 48000)
    for start in range(0, signal.size, 960):
        piece = signal[start : start + 960]
        if piece.size < 960:
            piece = np.pad(piece, (0, 960 - piece.size))
        frame = av.AudioFrame.from_ndarray(piece.reshape(1, -1), format="flt", layout="mono")
        frame.sample_rate = 48000
        frame.pts = start
        for packet in stream.encode(frame):
            container.mux(packet)
    for packet in stream.encode(None):
        container.mux(packet)
    container.close()
    return buf.getvalue()


def _zcr(samples: np.ndarray) -> float:
    signs = np.sign(samples.astype(np.float64))
    return float(np.mean(signs[1:] != signs[:-1]))


def _rms(samples: np.ndarray) -> float:
    return float(np.sqrt(np.mean(samples.astype(np.float64) ** 2)))


@pytest.fixture
def captured_upload(monkeypatch):
    monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "0")
    store: dict[str, bytes] = {}
    assembler = AudioAssemblerService(minio_client=MagicMock(), kafka_producer=MagicMock())

    def _capture(file_path: str, object_key: str) -> None:
        store[object_key] = Path(file_path).read_bytes()

    assembler._upload_to_minio = _capture  # type: ignore[method-assign]
    return assembler, store


def _read_wav(data: bytes) -> tuple[np.ndarray, int]:
    with wave.open(io.BytesIO(data), "rb") as wf:
        rate = wf.getframerate()
        assert wf.getnchannels() == 1 and wf.getsampwidth() == 2
        return np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2"), rate


# ── metadata parsing ──────────────────────────────────────────────────────


def test_parse_audio_format_maps_wire_enum_and_ignores_unknown() -> None:
    assert parse_audio_format("pcm_s16le_16k") == "pcm"
    assert parse_audio_format("webm_opus") == "webm"
    assert parse_audio_format("mp3") is None
    assert parse_audio_format(None) is None


def test_extract_audio_format_from_grpc_metadata() -> None:
    ctx = MagicMock()
    ctx.invocation_metadata.return_value = [("x-audio-format", "pcm_s16le_16k")]
    assert extract_audio_format(ctx) == "pcm"


def test_uri_encoded_hotwords_keep_commas_and_vietnamese() -> None:
    raw = "%C4%90%E1%BA%A1i%20h%E1%BB%8Dc%20B%C3%A1ch%20khoa,Node.js,CI%2C%20CD"
    assert decode_stt_hotwords(raw, "uri") == ["Đại học Bách khoa", "Node.js", "CI, CD"]
    # Legacy (no encoding header): plain split, caller keeps its own list.
    ctx = MagicMock()
    ctx.invocation_metadata.return_value = [("x-stt-hotwords", "a,b")]
    assert extract_stt_hotwords(ctx) is None
    ctx.invocation_metadata.return_value = [
        ("x-stt-hotwords", raw),
        ("x-stt-hotwords-encoding", "uri"),
    ]
    assert extract_stt_hotwords(ctx) == ["Đại học Bách khoa", "Node.js", "CI, CD"]


# ── engine: declared PCM vs legacy detection ──────────────────────────────


def _engine_with_fake_model(monkeypatch) -> tuple[WhisperTranscriptionEngine, MagicMock]:
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    engine = WhisperTranscriptionEngine(model_name="tiny", config=StreamConfig())
    segment = MagicMock(text="xin chào các anh chị", no_speech_prob=0.1, avg_logprob=-0.2, start=0.0, end=1.0)
    info = MagicMock(language="vi", language_probability=0.95, all_language_probs=[])
    model = MagicMock()
    model.transcribe.side_effect = lambda *a, **k: (iter([segment]), info)
    engine._model = model
    engine._loaded = True
    engine._device = "cuda"
    vad = MagicMock(last_max_prob=0.95)
    vad.trim_speech.side_effect = lambda audio: np.asarray(audio, dtype=np.float32).reshape(-1)
    engine._vad = vad
    return engine, model


def _pcm_chunks(seconds: float, chunk_ms: int = 200) -> list[bytes]:
    pcm = (_speech_like(seconds, 16000, 0.3) * 32767).astype("<i2").tobytes()
    step = 16 * 2 * chunk_ms
    return [pcm[i : i + step] for i in range(0, len(pcm), step)]


def test_declared_pcm_emits_partial_before_64kb(monkeypatch) -> None:
    engine, model = _engine_with_fake_model(monkeypatch)
    engine.set_input_format("pcm")
    fed = 0
    partials = []
    for chunk in _pcm_chunks(1.6):  # 1.6 s = 51 200 bytes < 64 000
        fed += len(chunk)
        partials.extend(engine.feed_chunk(chunk))
        if partials:
            break
    assert fed < 64_000
    assert partials and not partials[0].is_final
    assert model.transcribe.called


def test_declared_pcm_starting_with_ebml_bytes_is_not_sniffed(monkeypatch) -> None:
    engine, _ = _engine_with_fake_model(monkeypatch)
    engine.set_input_format("pcm")
    engine.feed_chunk(b"\x1a\x45\xdf\xa3" + b"\x00\x10" * 100)
    assert engine._format == "pcm"
    assert engine._decoder is None
    assert len(engine._audio_buffer) == 204


def test_declared_pcm_keeps_odd_byte_carry(monkeypatch) -> None:
    engine, _ = _engine_with_fake_model(monkeypatch)
    engine.set_input_format("pcm")
    engine.feed_chunk(b"\x01\x02\x03")
    engine.feed_chunk(b"\x04")
    assert bytes(engine._audio_buffer) == b"\x01\x02\x03\x04"


def test_legacy_unknown_bytes_still_wait_for_64kb_then_assume_pcm(monkeypatch) -> None:
    engine, _ = _engine_with_fake_model(monkeypatch)
    engine.feed_chunk(b"\x00\x10" * 10_000)  # 20 KB, no header, no declared format
    assert engine._format is None
    engine.feed_chunk(b"\x00\x10" * 25_000)  # crosses 64 KB
    assert engine._format == "pcm"


def test_reset_clears_declared_format(monkeypatch) -> None:
    engine, _ = _engine_with_fake_model(monkeypatch)
    engine.set_input_format("pcm")
    engine.reset()
    assert engine._input_format is None and engine._format is None


# ── incremental decoder ───────────────────────────────────────────────────


def test_incremental_decoder_is_linear_and_bit_exact() -> None:
    data = _make_webm_opus(seconds=40.0)
    full = decode_container_to_pcm16(data, "webm")
    decoder = IncrementalContainerDecoder("webm", 16000)
    out = bytearray()
    for i in range(0, len(data), 2048):
        decoder.feed(data[i : i + 2048])
        out += decoder.poll()
    out += decoder.poll(force=True)
    assert bytes(out) == full
    polls = len(data) / IncrementalContainerDecoder.MIN_NEW_BYTES
    quadratic = polls * len(data) / 2
    # Old behaviour re-demuxed the whole buffer per poll (~quadratic bytes).
    assert decoder.demuxed_bytes < quadratic / 3
    assert abs(len(full) / 32000 - 40.0) < 0.05


# ── assembler: stored answer WAV ──────────────────────────────────────────


def _assemble(assembler, chunks: list[bytes], input_format: str | None):
    state = assembler.begin_assembly(session_id="s1", question_id="q1", user_id="u1")
    state.input_format = input_format
    for chunk in chunks:
        assembler.append_chunk(state, chunk)
    return assembler.finish_assembly(state)


def test_pcm_answer_round_trips_into_wav(captured_upload) -> None:
    assembler, store = captured_upload
    chunks = _pcm_chunks(1.0)
    _assemble(assembler, chunks, "pcm")
    samples, rate = _read_wav(next(iter(store.values())))
    assert rate == 16000
    assert samples.tobytes() == b"".join(chunks)


def test_webm_answer_is_decoded_to_speech_not_noise(captured_upload) -> None:
    assembler, store = captured_upload
    data = _make_webm_opus(seconds=3.0)
    chunks = [data[i : i + 4000] for i in range(0, len(data), 4000)]
    _assemble(assembler, chunks, "webm")
    wav = next(iter(store.values()))
    assert wav[:4] == b"RIFF"
    assert b"\x1a\x45\xdf\xa3" not in wav[:64]  # no EBML right after the header
    samples, rate = _read_wav(wav)
    assert rate == 16000
    assert abs(samples.size / 16000 - 3.0) < 0.1
    assert _zcr(samples) < 0.1  # white noise ≈ 0.5
    assert 1000 < _rms(samples) < 15000  # the bug stored ~18 700 RMS noise


def test_legacy_client_webm_is_detected_and_decoded(captured_upload) -> None:
    assembler, store = captured_upload
    data = _make_webm_opus(seconds=2.0)
    _assemble(assembler, [data[:5000], data[5000:]], None)
    samples, _ = _read_wav(next(iter(store.values())))
    assert _zcr(samples) < 0.1 and samples.size > 16000


def test_recorder_restart_segments_are_concatenated(captured_upload) -> None:
    assembler, store = captured_upload
    first, second = _make_webm_opus(seconds=1.5), _make_webm_opus(seconds=2.0)
    _assemble(assembler, [first[:3000], first[3000:], second[:3000], second[3000:]], "webm")
    samples, _ = _read_wav(next(iter(store.values())))
    assert abs(samples.size / 16000 - 3.5) < 0.15


def test_declared_webm_without_header_fails_instead_of_storing_noise(captured_upload) -> None:
    assembler, store = captured_upload
    with pytest.raises(AudioAssemblyError):
        _assemble(assembler, [os.urandom(20_000)], "webm")
    assert store == {}
