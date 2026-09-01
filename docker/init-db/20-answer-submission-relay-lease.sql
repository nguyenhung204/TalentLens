-- Existing databases created before migration 19 used `signaled -> pending`
-- after an uncertain gRPC outcome.  A timeout does not prove Temporal did not
-- receive the signal, so distinguish that condition as `retry_wait` and use a
-- lease for in-flight delivery.
ALTER TABLE interview_answer_submissions
    DROP CONSTRAINT IF EXISTS interview_answer_submissions_status_check;

ALTER TABLE interview_answer_submissions
    ADD CONSTRAINT interview_answer_submissions_status_check
    CHECK (status IN ('pending', 'delivering', 'retry_wait', 'signaled', 'processed', 'rejected'));

ALTER TABLE interview_answer_submissions
    ADD COLUMN IF NOT EXISTS lease_token UUID,
    ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;

DROP INDEX IF EXISTS idx_answer_submissions_relay;
CREATE INDEX idx_answer_submissions_relay
    ON interview_answer_submissions (next_attempt_at, lease_expires_at, created_at)
    WHERE status IN ('pending', 'delivering', 'retry_wait', 'signaled');
