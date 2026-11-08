"""SQL for the rich-media recovery queue (``rich_media_jobs``).

Policy (lease length, backoff, attempt cap) lives in :mod:`.jobs`; this module
only runs statements on the connection it is given and never commits.
"""

from __future__ import annotations

from typing import Any

# Never-tried work (fresh sessions, or an expired lease of one) goes before
# retries, then by due time. Ordering only by next_attempt_at let a backlog of
# overdue retries starve a just-completed interview indefinitely.
CLAIM_ORDER_SQL = (
    "CASE WHEN attempt_count = 0 THEN 0 ELSE 1 END ASC, "
    "next_attempt_at ASC, created_at ASC"
)


def create_job_schema(conn: Any) -> None:
    """Create the recovery ledger for both fresh and already-initialized DBs."""
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS rich_media_jobs (
                session_id UUID PRIMARY KEY REFERENCES interview_sessions(id) ON DELETE CASCADE,
                manifest_revision INTEGER NOT NULL DEFAULT 0,
                status VARCHAR(20) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'processing', 'retry_wait', 'ready', 'failed')),
                attempt_count INTEGER NOT NULL DEFAULT 0,
                next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                lease_token UUID,
                lease_expires_at TIMESTAMPTZ,
                last_error TEXT,
                last_started_at TIMESTAMPTZ,
                last_completed_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_rich_media_jobs_due
                ON rich_media_jobs (next_attempt_at, created_at)
                WHERE status IN ('pending', 'retry_wait');
            """
        )


def upsert_pending_job(
    conn: Any,
    session_id: str,
    manifest_revision: int,
    reset_ready: bool,
) -> None:
    """Queue ``session_id`` without disturbing an in-flight same revision."""
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO rich_media_jobs
                (session_id, manifest_revision, status, next_attempt_at)
            VALUES (%s, %s, 'pending', NOW())
            ON CONFLICT (session_id) DO UPDATE SET
                manifest_revision = GREATEST(
                    rich_media_jobs.manifest_revision,
                    EXCLUDED.manifest_revision
                ),
                status = CASE
                    WHEN EXCLUDED.manifest_revision > rich_media_jobs.manifest_revision
                      OR (%s AND rich_media_jobs.status = 'ready')
                    THEN 'pending'
                    ELSE rich_media_jobs.status
                END,
                attempt_count = CASE
                    WHEN EXCLUDED.manifest_revision > rich_media_jobs.manifest_revision
                      OR (%s AND rich_media_jobs.status = 'ready')
                    THEN 0
                    ELSE rich_media_jobs.attempt_count
                END,
                next_attempt_at = CASE
                    WHEN EXCLUDED.manifest_revision > rich_media_jobs.manifest_revision
                      OR (%s AND rich_media_jobs.status = 'ready')
                    THEN NOW()
                    ELSE rich_media_jobs.next_attempt_at
                END,
                lease_token = CASE
                    WHEN EXCLUDED.manifest_revision > rich_media_jobs.manifest_revision
                      OR (%s AND rich_media_jobs.status = 'ready')
                    THEN NULL
                    ELSE rich_media_jobs.lease_token
                END,
                lease_expires_at = CASE
                    WHEN EXCLUDED.manifest_revision > rich_media_jobs.manifest_revision
                      OR (%s AND rich_media_jobs.status = 'ready')
                    THEN NULL
                    ELSE rich_media_jobs.lease_expires_at
                END,
                last_error = CASE
                    WHEN EXCLUDED.manifest_revision > rich_media_jobs.manifest_revision
                      OR (%s AND rich_media_jobs.status = 'ready')
                    THEN NULL
                    ELSE rich_media_jobs.last_error
                END,
                updated_at = NOW()
            """,
            (
                session_id,
                manifest_revision,
                reset_ready,
                reset_ready,
                reset_ready,
                reset_ready,
                reset_ready,
                reset_ready,
            ),
        )


def claim_due_row(conn: Any, token: str, lease_seconds: int) -> tuple | None:
    """Lock one due job and lease it to ``token``; None when nothing is due.

    The caller commits (also when this returns None, to end the implicit
    transaction). psycopg2 opens that transaction on the first statement; an
    explicit ``BEGIN`` only made PostgreSQL log "already a transaction in
    progress" on every poll.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT session_id, manifest_revision, attempt_count
            FROM rich_media_jobs
            WHERE (status IN ('pending', 'retry_wait') AND next_attempt_at <= NOW())
               OR (status = 'processing' AND lease_expires_at <= NOW())
            ORDER BY """
            + CLAIM_ORDER_SQL
            + """
            LIMIT 1
            FOR UPDATE SKIP LOCKED
            """
        )
        row = cur.fetchone()
        if not row:
            return None
        cur.execute(
            """
            UPDATE rich_media_jobs
               SET status = 'processing',
                   lease_token = %s,
                   lease_expires_at = NOW() + (%s * INTERVAL '1 second'),
                   last_started_at = NOW(),
                   updated_at = NOW()
             WHERE session_id = %s
            """,
            (token, lease_seconds, row[0]),
        )
    return row


def mark_job_ready(conn: Any, session_id: str, manifest_revision: int, lease_token: str) -> bool:
    """Finish only the revision/lease that was actually processed."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE rich_media_jobs
               SET status = 'ready',
                   attempt_count = 0,
                   next_attempt_at = NOW(),
                   lease_token = NULL,
                   lease_expires_at = NULL,
                   last_error = NULL,
                   last_completed_at = NOW(),
                   updated_at = NOW()
             WHERE session_id = %s
               AND manifest_revision = %s
               AND lease_token = %s
            """,
            (session_id, manifest_revision, lease_token),
        )
        return cur.rowcount == 1


def release_job_lease(
    conn: Any,
    *,
    status: str,
    attempt_count: int,
    delay_seconds: float,
    error: str,
    session_id: str,
    manifest_revision: int,
    lease_token: str,
) -> bool:
    """Release a failed lease with the new status / attempt count / next due time."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE rich_media_jobs
               SET status = %s,
                   attempt_count = %s,
                   next_attempt_at = NOW() + (%s * INTERVAL '1 second'),
                   lease_token = NULL,
                   lease_expires_at = NULL,
                   last_error = %s,
                   updated_at = NOW()
             WHERE session_id = %s
               AND manifest_revision = %s
               AND lease_token = %s
            """,
            (
                status,
                attempt_count,
                delay_seconds,
                error,
                session_id,
                manifest_revision,
                lease_token,
            ),
        )
        return cur.rowcount == 1


def find_unhealthy_sessions(conn: Any, limit: int) -> list[tuple[str, int]]:
    """Sessions whose durable outputs are incomplete: ``(session_id, revision)``."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT s.id, s.media_manifest_revision
            FROM interview_sessions AS s
            WHERE s.status IN (
                'awaiting_media', 'completed', 'evaluating',
                'evaluation_failed', 'media_failed', 'system_failed'
            )
              AND EXISTS (
                SELECT 1 FROM interview_media AS media
                WHERE media.session_id = s.id AND media.media_type IN ('video', 'screen')
                UNION ALL
                SELECT 1 FROM media_upload_reservations AS reservation
                WHERE reservation.session_id = s.id
                  AND reservation.status = 'verified'
                  AND reservation.media_type IN ('video', 'screen')
              )
              AND (
                NOT EXISTS (
                    SELECT 1 FROM interview_pip_media AS pip
                    WHERE pip.session_id = s.id AND pip.status = 'ready'
                )
                OR NOT EXISTS (
                    SELECT 1 FROM interview_sentence_chapters AS chapter
                    WHERE chapter.session_id = s.id
                )
              )
              -- Skip sessions already queued, running or terminally failed at
              -- this revision: re-enqueueing them is a no-op, and keeping them
              -- in the oldest-first LIMIT window would hide newer sessions.
              AND NOT EXISTS (
                SELECT 1 FROM rich_media_jobs AS job
                WHERE job.session_id = s.id
                  AND job.status IN ('pending', 'processing', 'retry_wait', 'failed')
                  AND job.manifest_revision >= s.media_manifest_revision
              )
            ORDER BY s.created_at ASC
            LIMIT %s
            """,
            (max(1, int(limit)),),
        )
        return [(str(row[0]), int(row[1] or 0)) for row in cur.fetchall()]
