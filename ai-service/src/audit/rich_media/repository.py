"""PostgreSQL persistence for rich-media reconstruction.

SQL and schema compatibility live here; rendering and Kafka polling do not.
"""

from __future__ import annotations

import logging
from typing import Any

from infrastructure.connection_config import db_connect

from .jobs import ensure_schema as ensure_job_schema
from .timeline import label_chapter_speakers

logger = logging.getLogger("rich_media_worker")


def _rollback_quietly(conn: Any) -> None:
    """Clear a failed transaction after a tolerant read; a rollback error is ignored."""
    try:
        conn.rollback()
    except Exception:  # noqa: BLE001
        pass


def _ensure_schema(conn) -> None:
    """Idempotent schema for envs that already had Postgres volume initialized."""
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS interview_sentence_chapters (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
                question_index INTEGER NOT NULL DEFAULT 0,
                sentence_index INTEGER NOT NULL DEFAULT 0,
                start_ms INTEGER NOT NULL DEFAULT 0,
                end_ms INTEGER NOT NULL DEFAULT 0,
                sentence_text TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (session_id, question_index, sentence_index)
            );
            CREATE TABLE IF NOT EXISTS interview_pip_media (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
                minio_path VARCHAR(500) NOT NULL,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                status VARCHAR(32) NOT NULL DEFAULT 'ready',
                error_message TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (session_id)
            );
            """
        )
        cur.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_interview_media_session_path
                ON interview_media (session_id, minio_path)
            """
        )
        # Migration 43 (speaker attribution) for volumes initialized earlier.
        cur.execute(
            """
            ALTER TABLE interview_sentence_chapters
                ADD COLUMN IF NOT EXISTS speaker VARCHAR(16)
            """
        )
    conn.commit()
    ensure_job_schema(conn)

def _db_connect():
    """Plain connection from the shared ai-service DB config (no secret default)."""
    return db_connect()

def _fetch_tts_clips(conn, session_id: str) -> list[tuple[int, str]]:
    """Return [(start_ms, minio_path), ...] for persisted AI TTS turns."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT start_ms, minio_path
            FROM interview_media
            WHERE session_id = %s
              AND media_type = 'tts'
            ORDER BY start_ms ASC, created_at ASC
            """,
            (session_id,),
        )
        return [(int(r[0] or 0), str(r[1])) for r in cur.fetchall()]

def _fetch_qa_audio(conn, session_id: str) -> list[tuple[int, str]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT question_index, answer_audio_path
            FROM interview_qa
            WHERE session_id = %s
              AND answer_audio_path IS NOT NULL
              AND answer_audio_path <> ''
            ORDER BY question_index ASC
            """,
            (session_id,),
        )
        return [(int(r[0]), str(r[1])) for r in cur.fetchall()]

def _fetch_media_chunks(
    conn, session_id: str
) -> dict[str, list[tuple[int, str, int]]]:
    """Return verified video/screen chunks, even before a manifest is finalized.

    A completed session can reach the worker just before the browser finalizes
    its manifest.  The reservation verification is already durable evidence
    that the object exists, so it is safe to reconstruct from it rather than
    discarding an otherwise playable recording.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT media_type, minio_path, start_ms, question_index,
                   created_at, verified_at
            FROM (
              SELECT im.media_type, im.minio_path, im.start_ms, im.question_index,
                     im.created_at, reservation.verified_at
              FROM interview_media AS im
              LEFT JOIN media_upload_reservations AS reservation
                ON reservation.session_id = im.session_id
               AND reservation.minio_path = im.minio_path
              WHERE im.session_id = %s
                AND im.media_type IN ('video', 'screen')
              UNION ALL
              SELECT reservation.media_type, reservation.minio_path,
                     reservation.chunk_index * 10000, reservation.question_index,
                     reservation.created_at, reservation.verified_at
              FROM media_upload_reservations AS reservation
              WHERE reservation.session_id = %s
                AND reservation.status = 'verified'
                AND reservation.media_type IN ('video', 'screen')
                AND NOT EXISTS (
                  SELECT 1 FROM interview_media AS im
                  WHERE im.session_id = reservation.session_id
                    AND im.minio_path = reservation.minio_path
                )
            ) AS chunks
            -- `chunk_index` is a local counter and historical pause/resume
            -- sessions may restart it at zero. `verified_at` is the durable
            -- capture/upload order; fall back to the media row timestamp for
            -- legacy segments that have no reservation.
            ORDER BY media_type, question_index ASC,
                     COALESCE(verified_at, created_at) ASC,
                     start_ms ASC
            """,
            (session_id, session_id),
        )
        out: dict[str, list[tuple[int, str, int]]] = {"video": [], "screen": []}
        for media_type, path, start_ms, qi, _created, _verified_at in cur.fetchall():
            key = "video" if media_type == "video" else "screen"
            out[key].append((int(start_ms or 0), str(path), int(qi)))
        return out

def _fetch_media_start_by_question(conn, session_id: str) -> dict[int, int]:
    """Fallback timeline from DB placeholders when ffprobe is unavailable.

    Gateway finalize writes ``chunk_index * 10000`` placeholders (matching
    MediaRecorder timeslice). Prefer probed durations from local chunks when
    processing rich media — this helper is only a degraded path.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT question_index, start_ms, end_ms
            FROM interview_media
            WHERE session_id = %s
              AND media_type = 'video'
            ORDER BY question_index ASC, start_ms ASC, created_at ASC
            """,
            (session_id,),
        )
        rows = cur.fetchall()
    if not rows:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT question_index, start_ms, end_ms
                FROM interview_media
                WHERE session_id = %s
                  AND media_type = 'screen'
                ORDER BY question_index ASC, start_ms ASC, created_at ASC
                """,
                (session_id,),
            )
            rows = cur.fetchall()

    starts: dict[int, int] = {}
    cursor_ms = 0
    for i, (qi, start_ms, end_ms) in enumerate(rows):
        qi_i = int(qi)
        if qi_i not in starts:
            starts[qi_i] = cursor_ms
        dur = max(0, int(end_ms or 0) - int(start_ms or 0))
        if dur <= 0:
            cur_start = int(start_ms or 0)
            if i + 1 < len(rows):
                next_start = int(rows[i + 1][1] or 0)
                if next_start > cur_start:
                    dur = next_start - cur_start
            if dur <= 0:
                dur = 10_000
        cursor_ms += dur
    return starts

def _persist_probed_chunk_timeline(
    conn,
    session_id: str,
    media_type: str,
    probed: list[tuple[str, int, int]],
) -> None:
    """Rewrite interview_media start/end from probed durations (global clock).

    ``probed`` is [(minio_path, question_index, duration_ms), ...] in stitch order.
    """
    if not probed:
        return
    cursor_ms = 0
    with conn.cursor() as cur:
        for minio_path, _qi, dur in probed:
            dur_i = max(0, int(dur))
            if dur_i <= 0:
                dur_i = 10_000
            cur.execute(
                """
                UPDATE interview_media
                   SET start_ms = %s, end_ms = %s
                 WHERE session_id = %s
                   AND media_type = %s
                   AND minio_path = %s
                """,
                (cursor_ms, cursor_ms + dur_i, session_id, media_type, minio_path),
            )
            cursor_ms += dur_i
    conn.commit()

def _session_language(conn, session_id: str) -> str | None:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT language_preference FROM interview_sessions WHERE id = %s",
            (session_id,),
        )
        row = cur.fetchone()
        if not row:
            return None
        lang = (row[0] or "").strip().lower()
        return lang if lang in ("vi", "en") else None


def _session_stt_hotwords(conn, session_id: str) -> list[str]:
    """Session STT hotwords persisted from audio.assembled (feedback.stt.hotwords).

    Hotwords are set once per session stream, so the first answer that has
    them is representative. Empty when none were recorded.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT feedback->'stt'->'hotwords'
            FROM interview_qa
            WHERE session_id = %s
              AND jsonb_typeof(feedback->'stt'->'hotwords') = 'array'
              AND jsonb_array_length(feedback->'stt'->'hotwords') > 0
            ORDER BY question_index ASC
            LIMIT 1
            """,
            (session_id,),
        )
        row = cur.fetchone()
    raw = row[0] if row else None
    if isinstance(raw, str):
        import json

        try:
            raw = json.loads(raw)
        except ValueError:
            return []
    if not isinstance(raw, list):
        return []
    return [str(word).strip() for word in raw if isinstance(word, str) and word.strip()]


def _fetch_answer_start_by_question(conn, session_id: str) -> dict[int, int]:
    """Real answer starts on the recording clock (``interview_qa.answer_start_ms``).

    Sampled by the browser when the mic opened for the answer turn (migration
    48). A volume without the column degrades to ``{}`` (estimate fallback).
    """
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT question_index, answer_start_ms
                FROM interview_qa
                WHERE session_id = %s
                  AND answer_start_ms IS NOT NULL
                """,
                (session_id,),
            )
            rows = cur.fetchall()
    except Exception:  # noqa: BLE001 — pre-migration-48 volume
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        return {}
    return {int(qi): max(0, int(ms)) for qi, ms in rows if ms is not None}


def _fetch_question_tts_end_by_question(conn, session_id: str) -> dict[int, int]:
    """End of each question's first (main question) TTS clip, recording clock.

    Soft turns (encourage/clarify…) share the index but come later, so the
    earliest clip per index is the question itself. Index 0 (greeting,
    closing, non-bank ids) is skipped. Tolerant read: a lookup failure
    degrades to ``{}`` (estimate only) after rolling back.
    """
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT question_index, start_ms, end_ms
                FROM interview_media
                WHERE session_id = %s
                  AND media_type = 'tts'
                  AND question_index > 0
                ORDER BY start_ms ASC, created_at ASC
                """,
                (session_id,),
            )
            rows = cur.fetchall()
    except Exception as exc:  # noqa: BLE001 — estimate only
        logger.warning("Question TTS lookup failed session=%s: %s", session_id, exc)
        _rollback_quietly(conn)
        return {}
    ends: dict[int, int] = {}
    for qi, start_ms, end_ms in rows:
        qi_i = int(qi)
        if qi_i not in ends:
            ends[qi_i] = max(int(start_ms or 0), int(end_ms or 0))
    return ends


def _fetch_tts_windows(conn, session_id: str) -> list[tuple[int, int]]:
    """``[(start_ms, end_ms), ...]`` of persisted AI TTS clips (recording clock)."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT start_ms, end_ms
            FROM interview_media
            WHERE session_id = %s
              AND media_type = 'tts'
            ORDER BY start_ms ASC
            """,
            (session_id,),
        )
        return [(int(r[0] or 0), int(r[1] or 0)) for r in cur.fetchall()]


def _replace_chapters(conn, session_id: str, chapters: list[dict[str, Any]]) -> None:
    """Persist chapters with speaker attribution (AI TTS window vs candidate)."""
    labelled = label_chapter_speakers(chapters, _fetch_tts_windows(conn, session_id))
    with conn.cursor() as cur:
        cur.execute(
            "DELETE FROM interview_sentence_chapters WHERE session_id = %s",
            (session_id,),
        )
        for ch in labelled:
            cur.execute(
                """
                INSERT INTO interview_sentence_chapters
                  (session_id, question_index, sentence_index, start_ms, end_ms,
                   sentence_text, speaker)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (session_id, question_index, sentence_index)
                DO UPDATE SET
                  start_ms = EXCLUDED.start_ms,
                  end_ms = EXCLUDED.end_ms,
                  sentence_text = EXCLUDED.sentence_text,
                  speaker = EXCLUDED.speaker
                """,
                (
                    session_id,
                    ch["question_index"],
                    ch["sentence_index"],
                    ch["start_ms"],
                    ch["end_ms"],
                    ch["sentence_text"],
                    ch["speaker"],
                ),
            )
    conn.commit()

def _upsert_pip(
    conn,
    session_id: str,
    *,
    minio_path: str | None,
    duration_ms: int,
    status: str,
    error_message: str | None = None,
) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO interview_pip_media
              (session_id, minio_path, duration_ms, status, error_message, updated_at)
            VALUES (%s, %s, %s, %s, %s, NOW())
            ON CONFLICT (session_id) DO UPDATE SET
              minio_path = EXCLUDED.minio_path,
              duration_ms = EXCLUDED.duration_ms,
              status = EXCLUDED.status,
              error_message = EXCLUDED.error_message,
              updated_at = NOW()
            """,
            (
                session_id,
                minio_path or "",
                duration_ms,
                status,
                error_message,
            ),
        )
    conn.commit()
