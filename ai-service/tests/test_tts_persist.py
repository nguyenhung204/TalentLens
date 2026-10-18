"""Unit tests for TTS WAV merge / persist helpers."""

from __future__ import annotations

import io
import os
import sys
import wave
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.tts_persist import (
    merge_wav_chunks,
    persist_tts_clip,
    question_index_from_id,
    wav_duration_ms,
)
from audit.rich_media.tts_clips import tts_clip_key_pattern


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
    assert insert_args[1] == 0  # unknown q-1 → index 0
    assert insert_args[3] == 2500  # start_ms
    assert insert_args[4] > 2500  # end_ms includes duration


def test_question_index_from_id():
    assert question_index_from_id("hr-q-3") == 3
    assert question_index_from_id("hr-q-3-encourage-1") == 3
    assert question_index_from_id("hr-q-2-clarify-2") == 2
    assert question_index_from_id("hr-q-3-followup-1") == 3
    assert question_index_from_id("hr-q-3-confirm-1") == 3
    assert question_index_from_id("4") == 4
    assert question_index_from_id("uuid-not-an-index") == 0
    assert question_index_from_id("") == 0


def test_persist_tts_clip_stores_hr_question_index():
    minio = MagicMock()
    conn = MagicMock()
    cur = MagicMock()
    conn.cursor.return_value.__enter__.return_value = cur
    conn.cursor.return_value.__exit__.return_value = False

    persist_tts_clip(
        minio_client=minio,
        bucket="interview-platform",
        session_id="11111111-1111-1111-1111-111111111111",
        question_id="hr-q-4-redirect-1",
        tts_start_ms=100,
        wav_bytes=_wav_bytes(),
        db_connect=lambda: conn,
        seq=1,
    )
    insert_args = cur.execute.call_args_list[1][0][1]
    assert insert_args[1] == 4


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


def test_tts_clip_key_pattern_is_exact_per_question():
    import re

    pattern = tts_clip_key_pattern("hr-q-2")
    assert re.search(pattern, "s3://b/sessions/s/tts/hr-q-2-69b56d0cf8c9.wav")
    # Soft-turn sibling and a longer index must not match (old LIKE did).
    assert not re.search(pattern, "s3://b/sessions/s/tts/hr-q-2-encourage-1-4c1ef70633ab.wav")
    assert not re.search(pattern, "s3://b/sessions/s/tts/hr-q-20-abc.wav")
    # '_' is literal, not a single-char wildcard.
    assert not re.search(tts_clip_key_pattern("a b"), "/tts/aXb-abc.wav")
    assert re.search(tts_clip_key_pattern("a b"), "/tts/a_b-abc.wav")


def test_persist_tts_clip_replaces_only_overlapping_same_key_rows():
    minio = MagicMock()
    conn = MagicMock()
    cur = MagicMock()
    conn.cursor.return_value.__enter__.return_value = cur
    conn.cursor.return_value.__exit__.return_value = False

    persist_tts_clip(
        minio_client=minio,
        bucket="b",
        session_id="s1",
        question_id="hr-q-2",
        tts_start_ms=78_000,
        wav_bytes=_wav_bytes(),
        db_connect=lambda: conn,
    )

    delete_sql, delete_args = cur.execute.call_args_list[0][0]
    assert "LIKE" not in delete_sql
    assert "minio_path ~ %s" in delete_sql
    assert "start_ms < %s" in delete_sql
    assert delete_args[1] == tts_clip_key_pattern("hr-q-2")
    # Window bounds: a repeat-question replay earlier in the session (its
    # end_ms <= 78000) survives; only an overlapping copy is replaced.
    assert delete_args[3] == 78_000
    assert delete_args[2] > 78_000


def test_persist_tts_clip_seq_never_contains_a_dash():
    minio = MagicMock()
    path = persist_tts_clip(
        minio_client=minio,
        bucket="b",
        session_id="s1",
        question_id="hr-q-1",
        tts_start_ms=0,
        wav_bytes=_wav_bytes(),
        db_connect=None,
        seq="a-b",
    )
    import re

    assert path and re.search(tts_clip_key_pattern("hr-q-1"), path)
