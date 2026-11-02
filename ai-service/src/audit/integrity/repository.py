"""SQL for the integrity audit worker (the only place it touches PostgreSQL).

Every function receives an open ``conn`` from the caller; commit / rollback
policy stays with the calling layer exactly as before the extraction.
"""

from __future__ import annotations

import logging
from typing import Any, Sequence

logger = logging.getLogger("integrity.worker")


# --- schema bootstrap ---------------------------------------------------------


def ensure_integrity_schema(conn: Any) -> None:
    """Idempotent schema for volumes initialized before 09-integrity-reports.sql.

    Does not commit; the caller owns the transaction.
    """
    with conn.cursor() as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS integrity_reports (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
                final_trust_score DECIMAL(4,3) NOT NULL DEFAULT 1.0,
                integrity_tag VARCHAR(16) NOT NULL DEFAULT 'GREEN'
                    CHECK (integrity_tag IN ('GREEN', 'YELLOW', 'RED')),
                vision_telemetry JSONB NOT NULL DEFAULT '{}'::jsonb,
                voice_biometrics JSONB NOT NULL DEFAULT '{}'::jsonb,
                behavioral_cadence JSONB NOT NULL DEFAULT '{}'::jsonb,
                action_taken VARCHAR(64) NOT NULL DEFAULT 'NONE',
                scorecard JSONB NOT NULL DEFAULT '{}'::jsonb,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (session_id)
            )
            """)
        cur.execute("""
            CREATE INDEX IF NOT EXISTS idx_integrity_reports_tag
                ON integrity_reports (integrity_tag)
            """)


# --- report -------------------------------------------------------------------


def upsert_integrity_report(
    conn: Any,
    *,
    report_id: str,
    session_id: str,
    final_trust_score: Any,
    integrity_tag: str,
    vision_telemetry_json: str,
    voice_biometrics_json: str,
    behavioral_cadence_json: str,
    action_taken: str,
    scorecard_json: str,
) -> None:
    """Insert or replace the session's integrity report row (no commit)."""
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO integrity_reports (
                id, session_id, final_trust_score, integrity_tag,
                vision_telemetry, voice_biometrics, behavioral_cadence,
                action_taken, scorecard
            ) VALUES (%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb,%s,%s::jsonb)
            ON CONFLICT (session_id) DO UPDATE SET
                final_trust_score = EXCLUDED.final_trust_score,
                integrity_tag = EXCLUDED.integrity_tag,
                vision_telemetry = EXCLUDED.vision_telemetry,
                voice_biometrics = EXCLUDED.voice_biometrics,
                behavioral_cadence = EXCLUDED.behavioral_cadence,
                action_taken = EXCLUDED.action_taken,
                scorecard = EXCLUDED.scorecard,
                updated_at = NOW()
            """,
            (
                report_id,
                session_id,
                final_trust_score,
                integrity_tag,
                vision_telemetry_json,
                voice_biometrics_json,
                behavioral_cadence_json,
                action_taken,
                scorecard_json,
            ),
        )


def get_session_status(conn: Any, session_id: str) -> str | None:
    """``interview_sessions.status`` for the session (None when no row)."""
    with conn.cursor() as cur:
        cur.execute("SELECT status FROM interview_sessions WHERE id = %s", (session_id,))
        row = cur.fetchone()
    return str(row[0]) if row else None


# --- artifact latch -----------------------------------------------------------


def fetch_session_artifacts(conn: Any, session_id: str) -> dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT question_index, answer_audio_path, feedback
            FROM interview_qa
            WHERE session_id = %s
            ORDER BY question_index ASC
            """,
            (session_id,),
        )
        qa_rows = cur.fetchall()
        cur.execute(
            """
            SELECT signal_type, value_json, question_index, created_at
            FROM observable_signals
            WHERE session_id = %s
            ORDER BY created_at ASC NULLS LAST
            """,
            (session_id,),
        )
        signal_rows = cur.fetchall()
    return {"qa": qa_rows, "signals": signal_rows}


def count_session_qa(conn: Any, session_id: str) -> int:
    """Number of ``interview_qa`` rows for the session (0 when none)."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT COUNT(*) FROM interview_qa WHERE session_id = %s",
            (session_id,),
        )
        row = cur.fetchone()
        return int(row[0] or 0) if row else 0


# --- proctoring evidence (tolerant reads) -------------------------------------


def _query(conn: Any, sql: str, params: tuple) -> list[tuple]:
    """Run one evidence query; any failure degrades to ``[]`` (rolls back)."""
    try:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return list(cur.fetchall())
    except Exception as exc:  # noqa: BLE001
        logger.info("integrity evidence query skipped: %s", exc)
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        return []


def fetch_session_status_and_capture_flags(conn: Any, session_id: str) -> list[tuple]:
    rows = _query(
        conn,
        "SELECT status, capture_flags FROM interview_sessions WHERE id = %s",
        (session_id,),
    )
    if not rows:
        rows = _query(
            conn, "SELECT status, NULL FROM interview_sessions WHERE id = %s", (session_id,)
        )
    return rows


def fetch_interrupt_reasons(conn: Any, session_id: str) -> list[tuple]:
    return _query(
        conn,
        "SELECT reasons FROM session_interrupt_events WHERE session_id = %s",
        (session_id,),
    )


def fetch_client_episode_totals(conn: Any, session_id: str) -> list[tuple]:
    return _query(
        conn,
        """
        SELECT type, COUNT(*), COALESCE(SUM(duration_ms), 0)
        FROM proctoring_events
        WHERE session_id = %s AND source = 'client'
        GROUP BY type
        """,
        (session_id,),
    )


def fetch_first_video_start_by_question(conn: Any, session_id: str) -> list[tuple]:
    return _query(
        conn,
        """
        SELECT question_index, MIN(start_ms)
        FROM interview_media
        WHERE session_id = %s AND media_type = 'video'
        GROUP BY question_index
        """,
        (session_id,),
    )


def fetch_answer_starts(conn: Any, session_id: str) -> list[tuple]:
    return _query(
        conn,
        """
        SELECT question_index, answer_start_ms
        FROM interview_qa
        WHERE session_id = %s AND answer_start_ms IS NOT NULL
        """,
        (session_id,),
    )


def fetch_tts_windows(conn: Any, session_id: str) -> list[tuple]:
    return _query(
        conn,
        """
        SELECT start_ms, end_ms FROM interview_media
        WHERE session_id = %s AND media_type = 'tts'
        ORDER BY start_ms
        """,
        (session_id,),
    )


# --- second-voice proctoring events -------------------------------------------


def replace_second_voice_events(
    conn: Any,
    session_id: str,
    rows: Sequence[tuple],
) -> None:
    """Delete this session's server ``second_voice`` rows, then insert ``rows``.

    Each row is the INSERT parameter tuple (see ``second_voice``). No commit.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            DELETE FROM proctoring_events
            WHERE session_id = %s AND source = 'server' AND type = 'second_voice'
            """,
            (session_id,),
        )
        for params in rows:
            cur.execute(
                """
                INSERT INTO proctoring_events
                  (session_id, client_event_id, source, type, severity,
                   started_at_ms, ended_at_ms, duration_ms, occurred_at,
                   question_index, meta)
                VALUES (%s, %s, 'server', 'second_voice', 'critical',
                        %s, %s, %s, NOW(), %s, %s::jsonb)
                ON CONFLICT (session_id, client_event_id) DO NOTHING
                """,
                params,
            )
