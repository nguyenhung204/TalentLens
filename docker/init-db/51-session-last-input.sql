-- 51: last candidate INPUT on a live interview (speech, answer, new question).
-- last_activity_at (47) is bumped by every audio chunk, so it cannot tell a
-- silent candidate from a speaking one. The idle watchdog in api-gateway pauses
-- an `interviewing` session whose last_input_at is older than the 3-minute rule
-- (plus a grace period: the browser normally pauses first). NULL on old rows.
-- Safe to re-run.

ALTER TABLE interview_sessions
    ADD COLUMN IF NOT EXISTS last_input_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_interview_sessions_idle_scan
    ON interview_sessions (last_input_at)
    WHERE status = 'interviewing';
