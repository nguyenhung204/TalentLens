-- turn_id is Temporal-owned conversational identity, distinct from question_id.
-- Nullable legacy rows are intentionally left readable; all new write paths
-- validate it at the API boundary before entering the durable relay.
ALTER TABLE interview_answer_submissions
    ADD COLUMN IF NOT EXISTS turn_id VARCHAR(500);

CREATE INDEX IF NOT EXISTS idx_answer_submissions_session_turn
    ON interview_answer_submissions (session_id, turn_id, created_at DESC);
