-- 55: admin console (job 005-admin-console).
-- Account lock + last login on users, the last-run record of maintenance jobs
-- (retention purge), and time-column indexes behind the admin trend charts.
-- Idempotent; the runner wraps each file in one transaction, so no
-- BEGIN/COMMIT and no CONCURRENTLY here. On a large production table, create
-- the indexes by hand with CONCURRENTLY first (IF NOT EXISTS then skips them).

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS disabled_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS disabled_reason TEXT,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_users_active_admins ON users (id) WHERE disabled_at IS NULL AND 'admin' = ANY(roles);

CREATE TABLE IF NOT EXISTS maintenance_job_runs (
  job_name TEXT PRIMARY KEY,
  status VARCHAR(20) NOT NULL CHECK (status IN ('running','succeeded','failed')),
  host TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_interview_sessions_created_at ON interview_sessions (created_at);
CREATE INDEX IF NOT EXISTS idx_interview_sessions_completed_at ON interview_sessions (completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_deliveries_created_at ON email_deliveries (created_at);
CREATE INDEX IF NOT EXISTS idx_email_deliveries_sent_at ON email_deliveries (sent_at) WHERE sent_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_deliveries_delivered_at ON email_deliveries (delivered_at) WHERE delivered_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_deliveries_failed_at ON email_deliveries (failed_at) WHERE failed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_events_created_at ON outbox_events (created_at);
CREATE INDEX IF NOT EXISTS idx_outbox_events_admin_list ON outbox_events (status, created_at DESC, id) WHERE status IN ('pending','failed');
CREATE INDEX IF NOT EXISTS idx_event_dead_letters_resolved_at ON event_dead_letters (resolved_at) WHERE resolved_at IS NOT NULL;
