"""SQL for persisted TTS clips (``interview_media`` rows with media_type='tts')."""

from __future__ import annotations

from typing import Any


def replace_tts_clip(
    conn: Any,
    *,
    session_id: str,
    key_pattern: str,
    question_index: int,
    minio_path: str,
    start_ms: int,
    end_ms: int,
) -> None:
    """Drop the overlapping row of the same question key, then insert this clip.

    Same playback persisted twice keeps only the newest copy. No commit.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            DELETE FROM interview_media
            WHERE session_id = %s
              AND media_type = 'tts'
              AND minio_path ~ %s
              AND start_ms < %s
              AND GREATEST(end_ms, start_ms + 1) > %s
            """,
            (
                session_id,
                key_pattern,
                max(end_ms, start_ms + 1),
                start_ms,
            ),
        )
        cur.execute(
            """
            INSERT INTO interview_media
              (session_id, question_index, media_type, minio_path, start_ms, end_ms)
            VALUES (%s, %s, 'tts', %s, %s, %s)
            """,
            (
                session_id,
                question_index,
                minio_path,
                start_ms,
                end_ms,
            ),
        )
