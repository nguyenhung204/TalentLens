-- `starting` rows are the small, explicit recovery set for DB -> Temporal.
-- The partial index avoids polling or indexing every live interview.
CREATE INDEX IF NOT EXISTS idx_interview_sessions_starting_recovery
    ON interview_sessions (created_at)
    WHERE status = 'starting';
