"""SQL for the evaluation context (read-only)."""

from __future__ import annotations

from typing import Any


def fetch_sentence_chapter_rows(conn: Any, session_id: str) -> list[tuple]:
    """``(question_index, sentence_index, start_ms, end_ms, sentence_text)`` rows."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT question_index, sentence_index, start_ms, end_ms, sentence_text
            FROM interview_sentence_chapters
            WHERE session_id = %s
            ORDER BY start_ms ASC, question_index ASC, sentence_index ASC
            """,
            (session_id,),
        )
        return cur.fetchall()
