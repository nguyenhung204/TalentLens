-- 46: liveness of background workers without an HTTP surface the gateway can
-- probe (ai-service rich-media and integrity workers). Each worker upserts its
-- row every ~15 s; the admin ops page marks a worker down when its row is
-- older than 60 s. Safe to re-run.

CREATE TABLE IF NOT EXISTS worker_heartbeats (
    worker_name TEXT PRIMARY KEY,
    host TEXT,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    meta JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_worker_heartbeats_seen
    ON worker_heartbeats (last_seen_at DESC);
