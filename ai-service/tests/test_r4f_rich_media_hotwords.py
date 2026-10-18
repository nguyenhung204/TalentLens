"""R4-F: rich-media backup re-STT uses hotwords + VAD (offline_answer_stt).

Hotwords travel the existing path: gRPC x-stt-hotwords -> assembly state ->
audio.assembled ``stt.hotwords`` -> gateway feedback.stt.hotwords -> worker.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "generated", "python"))

from audio.recording.events import publish_assembled_event  # noqa: E402
from audio.recording.models import AudioAssemblyResult, AudioAssemblyState  # noqa: E402
from audit.rich_media import repository, session_processing  # noqa: E402


def _cursor_conn(row):
    cur = MagicMock()
    cur.fetchone.return_value = row
    conn = MagicMock()
    conn.cursor.return_value.__enter__.return_value = cur
    return conn, cur


def test_assembled_event_carries_session_hotwords_under_stt():
    producer = MagicMock()
    state = AudioAssemblyState(session_id="s1", question_id="q1", user_id="u1")
    state.hotwords = ["PostgreSQL", "Docker"]
    result = AudioAssemblyResult(
        session_id="s1", question_id="q1", minio_path="a.wav", duration_ms=1, file_size_bytes=2
    )

    assert publish_assembled_event(producer, state, result) is True

    payload = producer.publish.call_args.kwargs["payload"]
    assert payload["stt"]["hotwords"] == ["PostgreSQL", "Docker"]


def test_assembled_event_without_hotwords_or_confidence_has_no_stt():
    producer = MagicMock()
    state = AudioAssemblyState(session_id="s1", question_id="q1", user_id="u1")
    result = AudioAssemblyResult(
        session_id="s1", question_id="q1", minio_path="a.wav", duration_ms=1, file_size_bytes=2
    )

    publish_assembled_event(producer, state, result)

    assert "stt" not in producer.publish.call_args.kwargs["payload"]


def test_session_stt_hotwords_reads_feedback_array():
    conn, cur = _cursor_conn((["PostgreSQL", "", 3, " Redis "],))

    assert repository._session_stt_hotwords(conn, "s1") == ["PostgreSQL", "Redis"]
    sql = cur.execute.call_args.args[0]
    assert "feedback->'stt'->'hotwords'" in sql


def test_session_stt_hotwords_empty_when_none_recorded():
    conn, _cur = _cursor_conn(None)

    assert repository._session_stt_hotwords(conn, "s1") == []


def test_hotwords_lookup_failure_never_blocks_media(monkeypatch):
    def boom(_conn, _sid):
        raise RuntimeError("db down")

    monkeypatch.setattr(session_processing, "_session_stt_hotwords", boom)
    conn = MagicMock()

    assert session_processing._load_session_hotwords(conn, "s1") == []
    conn.rollback.assert_called_once()


def test_write_back_uses_offline_answer_stt_with_hotwords(monkeypatch):
    calls = {}

    def fake_transcribe(path, *, language=None, hotwords=None, model_name=None):
        calls.update(path=path, language=language, hotwords=hotwords, model_name=model_name)
        return "em làm PostgreSQL"

    monkeypatch.setattr(session_processing, "transcribe_answer_offline", fake_transcribe)
    monkeypatch.setattr(session_processing, "rich_media_whisper_model", lambda: "medium")

    text = session_processing.transcribe_answer_for_write_back(
        Path("a.wav"), language="vi", hotwords=["PostgreSQL"]
    )

    assert text == "em làm PostgreSQL"
    assert calls == {
        "path": Path("a.wav"),
        "language": "vi",
        "hotwords": ["PostgreSQL"],
        "model_name": "medium",
    }


def test_session_processing_no_longer_uses_chapter_offline_stt():
    assert not hasattr(session_processing, "transcribe_answer_text_offline")
