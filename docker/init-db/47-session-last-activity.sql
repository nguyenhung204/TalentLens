-- 47: last observed candidate activity on a live interview session.
-- The realtime gateway bumps it (throttled, ~once a minute per session) on
-- session:join, audio chunks and disconnect. The abandoned-session reaper in
-- api-gateway closes interviewing/paused sessions idle past their named
-- thresholds (reason 'abandoned_timeout'). NULL on old rows: the reaper falls
-- back to GREATEST(last_activity_at, paused_at, started_at, created_at).
-- Safe to re-run.

ALTER TABLE interview_sessions
    ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;

-- Reaper scan: only the two live states it closes, oldest activity first.
CREATE INDEX IF NOT EXISTS idx_interview_sessions_live_activity
    ON interview_sessions (status, last_activity_at)
    WHERE status IN ('interviewing', 'paused');
