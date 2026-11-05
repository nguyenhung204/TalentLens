"""Characterization of the SQL issued by audit/rich-media/heartbeat/quote code.

Pins the statements, parameters and commit points so moving SQL into
repositories keeps behaviour identical. No real database: a recording fake conn.
"""

from __future__ import annotations

import json
import pytest
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from audit import worker_heartbeat
from audit.rich_media import offline_transcription as off
from audit.rich_media import tts_clips
from interview.evaluation import quote_alignment


def _norm(sql: str) -> str:
    return " ".join(sql.split())


class FakeCursor:
    def __init__(self, conn: "FakeConn") -> None:
        self.conn = conn
        self.rowcount = 1
        self._rows: list = []

    def __enter__(self):
        return self

    def __exit__(self, *_a):
        return False

    def execute(self, sql, params=None):
        self.conn.log.append(("execute", _norm(sql), params))
        self._rows = list(self.conn.results.pop(0)) if self.conn.results else []

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)


class FakeConn:
    def __init__(self, results: list | None = None) -> None:
        self.results = list(results or [])
        self.log: list[tuple] = []

    def cursor(self):
        return FakeCursor(self)

    def commit(self):
        self.log.append(("commit",))

    def rollback(self):
        self.log.append(("rollback",))

    def close(self):
        self.log.append(("close",))


def _kinds(conn: FakeConn) -> list[str]:
    out = []
    for entry in conn.log:
        if entry[0] == "execute":
            out.append(entry[1].split()[0])
        else:
            out.append(entry[0])
    return out


# --- offline transcript write-back --------------------------------------------

LIVE = "I built a cache with redis for sessions"
ROW = ("qa-1", LIVE, {"x": 1}, "Tell me about cache", "Ann", "{}", "jd", "[]")


def test_write_back_offline_wins_updates_answer_and_feedback():
    conn = FakeConn(results=[[ROW], []])
    with patch.object(off, "should_prefer_offline", return_value=True):
        ok = off.write_back_answer_text(
            conn, session_id="s1", question_index=2, offline_text="  I built a redis cache for sessions  "
        )
    assert ok is True
    assert _kinds(conn) == ["SELECT", "UPDATE", "commit"]
    assert conn.log[0][2] == ("s1", 2)
    sql, params = conn.log[1][1], conn.log[1][2]
    assert sql.startswith("UPDATE interview_qa SET answer_text = %s, feedback")
    assert params[0] == "I built a redis cache for sessions"
    assert params[2] == "qa-1"
    fb = json.loads(params[1])
    assert fb["x"] == 1
    assert fb["answer_text_live"] == LIVE
    assert fb["answer_text_offline"] == "I built a redis cache for sessions"
    assert fb["transcript_source"] == "offline"


def test_write_back_live_kept_when_adjudication_rejects():
    conn = FakeConn(results=[[ROW], []])
    with patch.object(off, "should_prefer_offline", return_value=False), patch(
        "audit.rich_media.transcript_adjudication.adjudicate_transcript", return_value=None
    ):
        ok = off.write_back_answer_text(
            conn, session_id="s1", question_index=2, offline_text="garbled"
        )
    assert ok is False
    assert _kinds(conn) == ["SELECT", "UPDATE", "commit"]
    assert "'transcript_source', 'live_kept'" in conn.log[1][1]
    assert conn.log[1][2] == ("garbled", "qa-1")


@pytest.fixture(autouse=True)
def _no_llm_merge(monkeypatch):
    """Write-back tests must never reach a real LLM."""
    monkeypatch.setenv("RICH_MEDIA_LLM_MERGE", "false")
    monkeypatch.setenv("RICH_MEDIA_LLM_ADJUDICATION", "false")


LIVE_GARBLED = (
    "I am the candidate for the software role. I built it with Kubernetis and "
    "Pusker SQL databases."
)
OFFLINE_CLEAN = "I built it with Kubernetes and PostgreSQL databases."
MERGED_OK = (
    "I am the candidate for the software role. I built it with Kubernetes and "
    "PostgreSQL databases."
)


def test_write_back_stores_the_semantic_merge_and_keeps_both_originals():
    from audit.rich_media.transcript_adjudication import TranscriptDecision

    conn = FakeConn(results=[[_row_for(LIVE_GARBLED)], []])
    decision = TranscriptDecision(
        text=MERGED_OK, source="llm_adjudicated", confidence=0.93, mode="semantic_merge"
    )
    with patch("audit.rich_media.transcript_merge.merge_transcripts", return_value=decision):
        ok = off.write_back_answer_text(
            conn, session_id="s1", question_index=1, offline_text=OFFLINE_CLEAN
        )
    assert ok is True
    assert _kinds(conn) == ["SELECT", "UPDATE", "commit"]
    params = conn.log[1][2]
    assert params[0] == MERGED_OK
    fb = json.loads(params[1])
    assert fb["answer_text_live"] == LIVE_GARBLED
    assert fb["answer_text_offline"] == OFFLINE_CLEAN
    assert fb["transcript_source"] == "llm_adjudicated"
    assert fb["transcript_adjudication"] == {"confidence": 0.93, "mode": "semantic_merge"}


def test_write_back_falls_back_to_live_when_merge_unavailable_and_offline_drops_a_sentence():
    conn = FakeConn(results=[[_row_for(LIVE_GARBLED)], []])
    with patch("audit.rich_media.transcript_merge.merge_transcripts", return_value=None):
        ok = off.write_back_answer_text(
            conn, session_id="s1", question_index=1, offline_text=OFFLINE_CLEAN
        )
    assert ok is False
    assert "'transcript_source', 'live_kept'" in conn.log[1][1]


def test_write_back_falls_back_to_offline_when_merge_unavailable_and_offline_is_complete():
    live = "I built a cache with redis for sessions"
    conn = FakeConn(results=[[_row_for(live)], []])
    with patch("audit.rich_media.transcript_merge.merge_transcripts", return_value=None):
        ok = off.write_back_answer_text(
            conn, session_id="s1", question_index=1, offline_text="I built a cache with Redis for user sessions"
        )
    assert ok is True
    assert conn.log[1][2][0] == "I built a cache with Redis for user sessions"


LIVE_TWO = (
    "I am the candidate interviewing for the software engineering role. "
    "I have extensive experience building scalable microservices with Node.js "
    "and PostgreSQL databases."
)
OFFLINE_ONE = (
    "I have extensive experience building scalable microservices with Node.js "
    "and PostgreSQL databases."
)


def _row_for(live):
    return ("qa-1", live, {}, "Tell me about yourself", "Ann", "{}", "jd", "[]")


def test_write_back_keeps_live_when_offline_dropped_a_sentence(monkeypatch):
    monkeypatch.setenv("RICH_MEDIA_LLM_ADJUDICATION", "false")
    conn = FakeConn(results=[[_row_for(LIVE_TWO)], []])
    ok = off.write_back_answer_text(
        conn, session_id="s1", question_index=1, offline_text=OFFLINE_ONE
    )
    assert ok is False
    assert _kinds(conn) == ["SELECT", "UPDATE", "commit"]
    assert "'transcript_source', 'live_kept'" in conn.log[1][1]
    assert "answer_text = %s" not in conn.log[1][1]


def test_write_back_keeps_live_when_adjudicator_picks_shorter_offline():
    from audit.rich_media.transcript_adjudication import TranscriptDecision

    conn = FakeConn(results=[[_row_for(LIVE_TWO)], []])
    shorter = TranscriptDecision(text=OFFLINE_ONE, source="offline", confidence=0.95)
    with patch(
        "audit.rich_media.transcript_adjudication.adjudicate_transcript", return_value=shorter
    ):
        ok = off.write_back_answer_text(
            conn, session_id="s1", question_index=1, offline_text=OFFLINE_ONE
        )
    assert ok is False
    assert "'transcript_source', 'live_kept'" in conn.log[1][1]


def test_write_back_still_accepts_same_length_glossary_repair_of_live():
    from audit.rich_media.transcript_adjudication import TranscriptDecision

    live = "I deployed it with Kubernetis and Docker"
    repaired = "I deployed it with Kubernetes and Docker"
    conn = FakeConn(results=[[_row_for(live)], []])
    decision = TranscriptDecision(text=repaired, source="llm_adjudicated", confidence=0.9)
    with patch(
        "audit.rich_media.transcript_adjudication.adjudicate_transcript", return_value=decision
    ):
        ok = off.write_back_answer_text(
            conn, session_id="s1", question_index=1, offline_text="I deployed it with kubernetes"
        )
    assert ok is True
    assert conn.log[1][1].startswith("UPDATE interview_qa SET answer_text = %s")
    assert conn.log[1][2][0] == repaired


def test_write_back_noop_without_row_or_text():
    conn = FakeConn(results=[[]])
    assert off.write_back_answer_text(conn, session_id="s1", question_index=2, offline_text="x") is False
    assert _kinds(conn) == ["SELECT"]
    conn = FakeConn()
    assert off.write_back_answer_text(conn, session_id="s1", question_index=2, offline_text="  ") is False
    assert conn.log == []


def test_mark_offline_attempted_sql_and_commit():
    conn = FakeConn()
    off.mark_offline_attempted(conn, session_id="s1", question_index=3)
    assert _kinds(conn) == ["UPDATE", "commit"]
    assert conn.log[0][2] == ("offline_failed", "s1", 3)
    assert "COALESCE(feedback->>'transcript_source', '') = ''" in conn.log[0][1]


def test_session_offline_ready_variants():
    assert off.session_offline_ready(FakeConn(results=[[(2, 2)]]), "s") is True
    assert off.session_offline_ready(FakeConn(results=[[(2, 1)]]), "s") is False
    assert off.session_offline_ready(FakeConn(results=[[(0, 0)]]), "s") is True
    assert off.session_offline_ready(FakeConn(results=[[]]), "s") is True


# --- TTS clip persistence -----------------------------------------------------


def test_persist_tts_clip_delete_then_insert_commit_close():
    conn = FakeConn()
    minio = type("M", (), {"put_object": lambda self, **kw: None})()
    import io
    import wave

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 16000)
    path = tts_clips.persist_tts_clip(
        minio_client=minio,
        bucket="b",
        session_id="s1",
        question_id="hr-q-4",
        tts_start_ms=1000,
        wav_bytes=buf.getvalue(),
        db_connect=lambda: conn,
        seq=7,
    )
    assert path == "s3://b/sessions/s1/tts/hr-q-4-7.wav"
    assert _kinds(conn) == ["DELETE", "INSERT", "commit", "close"]
    assert conn.log[0][2][0] == "s1"
    assert conn.log[1][2] == ("s1", 4, path, 1000, 2000)


# --- worker heartbeat ---------------------------------------------------------


def test_write_heartbeat_upserts_and_commits():
    conn = FakeConn()
    worker_heartbeat.write_heartbeat(conn, "integrity-worker", "h1", {"pid": 1})
    assert _kinds(conn) == ["INSERT", "commit"]
    assert "ON CONFLICT (worker_name) DO UPDATE" in conn.log[0][1]
    assert conn.log[0][2] == ("integrity-worker", "h1", json.dumps({"pid": 1}, default=str))


# --- sentence chapters load ---------------------------------------------------


def test_load_sentence_chapters_maps_rows_and_closes():
    conn = FakeConn(results=[[(1, 0, 10, 20, "hello"), (1, 1, 20, 30, "bye")]])
    with patch.object(tts_clips, "default_db_connect", return_value=conn):
        out = quote_alignment.load_sentence_chapters("s1")
    assert out == [
        {"question_index": 1, "sentence_index": 0, "start_ms": 10, "end_ms": 20, "sentence_text": "hello"},
        {"question_index": 1, "sentence_index": 1, "start_ms": 20, "end_ms": 30, "sentence_text": "bye"},
    ]
    assert conn.log[0][2] == ("s1",)
    assert "ORDER BY start_ms ASC, question_index ASC, sentence_index ASC" in conn.log[0][1]
    assert conn.log[-1] == ("close",)
    assert quote_alignment.load_sentence_chapters("") == []
