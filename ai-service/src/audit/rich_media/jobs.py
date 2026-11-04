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

from infrastructure.unit_of_work import unit_of_work

from .job_repository import (  # noqa: F401 - CLAIM_ORDER_SQL re-exported for tests
    CLAIM_ORDER_SQL,
    claim_due_row,
    create_job_schema,
    find_unhealthy_sessions,
    mark_job_ready,
    release_job_lease,
    upsert_pending_job,
)


RETRY_INITIAL_SECONDS = float(
    os.environ.get("RICH_MEDIA_RETRY_INITIAL_SECONDS", "15")
)
RETRY_MAX_SECONDS = float(os.environ.get("RICH_MEDIA_RETRY_MAX_SECONDS", "1800"))
LEASE_SECONDS = int(os.environ.get("RICH_MEDIA_JOB_LEASE_SECONDS", "2700"))
# Retries stop here and the job lands in an explicit 'failed' state, so a
# permanently broken session (e.g. no verified camera/screen media) does not
# cycle forever. With the defaults the last retry is ~1h after the first.
MAX_ATTEMPTS = max(1, int(os.environ.get("RICH_MEDIA_MAX_ATTEMPTS", "8")))


@dataclass(frozen=True)
class RichMediaJob:
    session_id: str
    manifest_revision: int
    lease_token: str
    attempt_count: int


def ensure_schema(conn: Any) -> None:
    """Create the recovery ledger for both fresh and already-initialized DBs."""
    with unit_of_work(conn):
        create_job_schema(conn)


def enqueue_job(
    conn: Any,
    session_id: str,
    manifest_revision: int = 0,
    *,
    reset_ready: bool = False,
) -> None:
    """Durably request processing without disturbing an in-flight same revision."""
    with unit_of_work(conn):
        upsert_pending_job(conn, session_id, max(0, int(manifest_revision)), reset_ready)


def claim_due_job(conn: Any) -> RichMediaJob | None:
    """Claim one due job with a bounded lease, safely across worker replicas."""
    token = str(uuid.uuid4())
    with unit_of_work(conn):
        row = claim_due_row(conn, token, LEASE_SECONDS)
    if not row:
        return None
    return RichMediaJob(
        session_id=str(row[0]),
        manifest_revision=int(row[1] or 0),
        lease_token=token,
        attempt_count=int(row[2] or 0),
    )


def mark_ready(conn: Any, job: RichMediaJob) -> bool:
    """Finish only the revision/lease that was actually processed."""
    with unit_of_work(conn):
        updated = mark_job_ready(conn, job.session_id, job.manifest_revision, job.lease_token)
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
    with unit_of_work(conn):
        updated = release_job_lease(
            conn,
            status="failed" if exhausted else "retry_wait",
            attempt_count=next_attempt,
            delay_seconds=delay_seconds,
            error=error[:4000],
            session_id=job.session_id,
            manifest_revision=job.manifest_revision,
            lease_token=job.lease_token,
        )
    return updated


def enqueue_unhealthy_sessions(conn: Any, *, limit: int = 20) -> int:
    """Backfill/reconcile sessions whose durable outputs are incomplete.

    This is intentionally independent of Kafka: events can expire before a new
    worker version starts, whereas verified media rows remain durable.
    """
    sessions = find_unhealthy_sessions(conn, max(1, int(limit)))

    for session_id, revision in sessions:
        enqueue_job(conn, session_id, revision, reset_ready=True)
    return len(sessions)
