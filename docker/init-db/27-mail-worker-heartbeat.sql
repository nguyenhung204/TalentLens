CREATE TABLE IF NOT EXISTS mail_worker_heartbeats (
    worker_id TEXT PRIMARY KEY,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_mail_worker_heartbeats_seen
    ON mail_worker_heartbeats(last_seen_at DESC);
