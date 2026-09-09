CREATE TABLE IF NOT EXISTS event_dead_letters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source VARCHAR(64) NOT NULL,
    event_id VARCHAR(255) NOT NULL,
    topic VARCHAR(255) NOT NULL,
    aggregate_type VARCHAR(100),
    aggregate_id VARCHAR(255),
    event_type VARCHAR(100),
    payload JSONB NOT NULL,
    error_message TEXT NOT NULL,
    retry_count INTEGER NOT NULL DEFAULT 0,
    failed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    UNIQUE (source, event_id)
);

CREATE INDEX IF NOT EXISTS idx_event_dead_letters_pending
    ON event_dead_letters (failed_at)
    WHERE resolved_at IS NULL;
