"""Chapter speaker attribution: sentences inside a TTS clip window are the AI's."""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.rich_media.repository import _replace_chapters
from audit.rich_media.timeline import label_chapter_speakers


def _ch(start: int, end: int, text: str = "x") -> dict:
    return {
        "question_index": 0,
        "sentence_index": 0,
        "start_ms": start,
        "end_ms": end,
        "sentence_text": text,
    }


def test_sentence_inside_tts_window_is_ai_rest_candidate():
    tts = [(0, 5_000), (20_000, 24_000)]
    out = label_chapter_speakers(
        [_ch(500, 4_000), _ch(6_000, 9_000), _ch(19_000, 23_000), _ch(23_500, 30_000)],
        tts,
    )
    assert [c["speaker"] for c in out] == ["ai", "candidate", "ai", "candidate"]


def test_no_tts_clips_means_everything_is_candidate():
    out = label_chapter_speakers([_ch(0, 1000), _ch(1000, 1000)], [])
    assert {c["speaker"] for c in out} == {"candidate"}


def test_zero_length_sentence_uses_its_start():
    out = label_chapter_speakers([_ch(2_000, 2_000)], [(1_000, 3_000)])
    assert out[0]["speaker"] == "ai"


class _Cursor:
    def __init__(self, log):
        self.log = log
        self._rows = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.log.append((sql, params))
        if "media_type = 'tts'" in sql:
            self._rows = [(0, 4_000)]

    def fetchall(self):
        return self._rows


class _Conn:
    def __init__(self):
        self.log = []

    def cursor(self):
        return _Cursor(self.log)

    def commit(self):
        pass


def test_replace_chapters_persists_speaker():
    conn = _Conn()
    _replace_chapters(conn, "s1", [_ch(100, 3_000), _ch(5_000, 8_000)])
    inserts = [p for sql, p in conn.log if "INSERT INTO interview_sentence_chapters" in sql]
    assert [p[-1] for p in inserts] == ["ai", "candidate"]
