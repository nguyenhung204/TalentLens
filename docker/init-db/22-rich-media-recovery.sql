-- Durable reconciliation for PiP/transcript generation. Kafka wakes workers,
-- but this table is authoritative when an event is missed or a worker restarts.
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

-- A repeated finalize request is a new manifest revision, not duplicate media.
CREATE UNIQUE INDEX IF NOT EXISTS idx_interview_media_session_path
    ON interview_media (session_id, minio_path);
