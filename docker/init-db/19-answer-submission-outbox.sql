-- Durable hand-off from the HTTP write path to Temporal submit_answer.
-- A client retry reuses submission_id; its payload hash must be identical.
CREATE TABLE IF NOT EXISTS interview_answer_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    submission_id VARCHAR(255) NOT NULL,
    payload_hash CHAR(64) NOT NULL,
    question_id VARCHAR(500) NOT NULL,
    turn_id VARCHAR(500) NOT NULL,
    question_index INTEGER NOT NULL,
    question_text TEXT NOT NULL,
    answer_text TEXT NOT NULL,
    answer_audio_path VARCHAR(500),
    answer_duration_ms BIGINT NOT NULL DEFAULT 0,
    qa_id UUID REFERENCES interview_qa(id) ON DELETE SET NULL,
    -- `delivering` is owned by a bounded lease.  A timeout moves to
    -- `retry_wait`, never back to `pending`: the prior Temporal signal may
    -- already have been accepted.
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'delivering', 'retry_wait', 'signaled', 'processed', 'rejected')),
    workflow_status VARCHAR(20),
    applied_action VARCHAR(50),
    signal_attempt_count INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_signal_at TIMESTAMPTZ,
    lease_token UUID,
    lease_expires_at TIMESTAMPTZ,
    processed_at TIMESTAMPTZ,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, submission_id)
);

-- Small recovery set: unsignaled rows and receipts that may have been lost.
CREATE INDEX IF NOT EXISTS idx_answer_submissions_relay
    ON interview_answer_submissions (next_attempt_at, lease_expires_at, created_at)
    WHERE status IN ('pending', 'delivering', 'retry_wait', 'signaled');

CREATE INDEX IF NOT EXISTS idx_answer_submissions_session_status
    ON interview_answer_submissions (session_id, status, created_at DESC);
