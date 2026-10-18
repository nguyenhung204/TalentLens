"""Durable, lease-based recovery queue for post-interview rich media.

Kafka is only a wake-up signal.  The database job is the source of truth, so
an event can be duplicated, delayed, or missed without losing a recording.
"""

from __future__ import annotations

# Durable retry queue for the rich-media bounded context.

import os
import uuid
from dataclasses import dataclass
from typing import Any


RETRY_INITIAL_SECONDS = float(
    os.environ.get("RICH_MEDIA_RETRY_INITIAL_SECONDS", "15")
)
RETRY_MAX_SECONDS = float(os.environ.get("RICH_MEDIA_RETRY_MAX_SECONDS", "1800"))
LEASE_SECONDS = int(os.environ.get("RICH_MEDIA_JOB_LEASE_SECONDS", "2700"))
# Retries stop here and the job lands in an explicit 'failed' state, so a
# permanently broken session (e.g. no verified camera/screen media) does not
# cycle forever. With the defaults the last retry is ~1h after the first.
MAX_ATTEMPTS = max(1, int(os.environ.get("RICH_MEDIA_MAX_ATTEMPTS", "8")))

# Never-tried work (fresh sessions, or an expired lease of one) goes before
# retries, then by due time. Ordering only by next_attempt_at let a backlog of
# overdue retries starve a just-completed interview indefinitely.
CLAIM_ORDER_SQL = (
    "CASE WHEN attempt_count = 0 THEN 0 ELSE 1 END ASC, "
    "next_attempt_at ASC, created_at ASC"
)


@dataclass(frozen=True)
class RichMediaJob:
    session_id: str
    manifest_revision: int
    lease_token: str
    attempt_count: int


def ensure_schema(conn: Any) -> None:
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
    conn.commit()


def enqueue_job(
    conn: Any,
    session_id: str,
    manifest_revision: int = 0,
    *,
    reset_ready: bool = False,
) -> None:
    """Durably request processing without disturbing an in-flight same revision."""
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
                max(0, int(manifest_revision)),
                reset_ready,
                reset_ready,
                reset_ready,
                reset_ready,
                reset_ready,
                reset_ready,
            ),
        )
    conn.commit()


def claim_due_job(conn: Any) -> RichMediaJob | None:
    """Claim one due job with a bounded lease, safely across worker replicas."""
    token = str(uuid.uuid4())
    with conn.cursor() as cur:
        cur.execute("BEGIN")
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
            conn.commit()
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
            (token, LEASE_SECONDS, row[0]),
        )
        conn.commit()
    return RichMediaJob(
        session_id=str(row[0]),
        manifest_revision=int(row[1] or 0),
        lease_token=token,
        attempt_count=int(row[2] or 0),
    )


def mark_ready(conn: Any, job: RichMediaJob) -> bool:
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
            (job.session_id, job.manifest_revision, job.lease_token),
        )
        updated = cur.rowcount == 1
    conn.commit()
    return updated


def schedule_retry(conn: Any, job: RichMediaJob, error: str) -> bool:
    """Release a failed lease: capped exponential backoff, then 'failed'.

    After ``MAX_ATTEMPTS`` attempts the job is parked as ``failed`` (terminal
    until a newer manifest revision re-enqueues it) instead of retrying.
    """
    next_attempt = int(job.attempt_count) + 1
    exhausted = next_attempt >= MAX_ATTEMPTS
    delay_seconds = min(
        RETRY_MAX_SECONDS,
        RETRY_INITIAL_SECONDS * (2 ** min(next_attempt - 1, 16)),
    )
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
                "failed" if exhausted else "retry_wait",
                next_attempt,
                delay_seconds,
                error[:4000],
                job.session_id,
                job.manifest_revision,
                job.lease_token,
            ),
        )
        updated = cur.rowcount == 1
    conn.commit()
    return updated


def enqueue_unhealthy_sessions(conn: Any, *, limit: int = 20) -> int:
    """Backfill/reconcile sessions whose durable outputs are incomplete.

    This is intentionally independent of Kafka: events can expire before a new
    worker version starts, whereas verified media rows remain durable.
    """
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
        sessions = [(str(row[0]), int(row[1] or 0)) for row in cur.fetchall()]

    for session_id, revision in sessions:
        enqueue_job(conn, session_id, revision, reset_ready=True)
    return len(sessions)
