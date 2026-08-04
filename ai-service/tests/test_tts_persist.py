"""Unit tests for TTS WAV merge / persist helpers."""

from __future__ import annotations

import io
import os
import sys
import wave
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.tts_persist import merge_wav_chunks, persist_tts_clip, wav_duration_ms


def _wav_bytes(*, frames: bytes = b"\x00\x01" * 100, rate: int = 22050) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(frames)
    return buf.getvalue()


def test_merge_wav_chunks_concatenates_pcm():
    a = _wav_bytes(frames=b"\x01\x02" * 10)
    b = _wav_bytes(frames=b"\x03\x04" * 10)
    merged = merge_wav_chunks([a, b])
    assert merged is not None
    with wave.open(io.BytesIO(merged), "rb") as wf:
        assert wf.getnframes() == 20


def test_wav_duration_ms():
    # 22050 frames at 22050 Hz ≈ 1000 ms
    wav = _wav_bytes(frames=b"\x00\x01" * 22050, rate=22050)
    assert abs(wav_duration_ms(wav) - 1000) <= 1


def test_persist_tts_clip_uploads_and_inserts():
    minio = MagicMock()
    conn = MagicMock()
    cur = MagicMock()
    conn.cursor.return_value.__enter__.return_value = cur
    conn.cursor.return_value.__exit__.return_value = False

    path = persist_tts_clip(
        minio_client=minio,
        bucket="interview-platform",
        session_id="11111111-1111-1111-1111-111111111111",
        question_id="q-1",
        tts_start_ms=2500,
        wav_bytes=_wav_bytes(frames=b"\x00\x01" * 2205, rate=22050),
        db_connect=lambda: conn,
        seq=7,
    )
    assert path and path.endswith("q-1-7.wav")
    minio.put_object.assert_called_once()
    # DELETE prior + INSERT
    assert cur.execute.call_count == 2
    insert_args = cur.execute.call_args_list[1][0][1]
    assert insert_args[3] == 2500  # start_ms
    assert insert_args[4] > 2500  # end_ms includes duration


def test_persist_tts_clip_unique_seq_by_default():
    minio = MagicMock()
    a = persist_tts_clip(
        minio_client=minio,
        bucket="b",
        session_id="s1",
        question_id="q",
        tts_start_ms=0,
        wav_bytes=_wav_bytes(),
        db_connect=None,
    )
    b = persist_tts_clip(
        minio_client=minio,
        bucket="b",
        session_id="s1",
        question_id="q",
        tts_start_ms=0,
        wav_bytes=_wav_bytes(),
        db_connect=None,
    )
    assert a and b and a != b
