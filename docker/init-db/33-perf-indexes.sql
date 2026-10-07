-- Performance indexes for hot gateway queries and the outbox relay lease.
-- Idempotent: safe on fresh initdb volumes and on upgraded databases.

-- Outbox relay lease (api-gateway OutboxRelayWorker). Rows are claimed by
-- stamping a lease token and pushing next_attempt_at forward, so Kafka is
-- published outside any transaction; outcomes are written back under the token.
ALTER TABLE outbox_events
    ADD COLUMN IF NOT EXISTS lease_token UUID;

-- Candidate/user interview history (SessionRepository.findByUser/countByUser)
-- and FK lookups that previously fell back to sequential scans.
CREATE INDEX IF NOT EXISTS idx_interview_sessions_user_created
    ON interview_sessions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_interview_sessions_candidate
    ON interview_sessions (candidate_id)
    WHERE candidate_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_interview_sessions_campaign
    ON interview_sessions (campaign_id)
    WHERE campaign_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_interview_sessions_invite
    ON interview_sessions (invite_id)
    WHERE invite_id IS NOT NULL;
-- HR report queue (ReportService.listReports): completed sessions per campaign
-- ordered by completion time.
CREATE INDEX IF NOT EXISTS idx_interview_sessions_completed_campaign
    ON interview_sessions (campaign_id, completed_at DESC)
    WHERE status = 'completed';

CREATE INDEX IF NOT EXISTS idx_candidates_user
    ON candidates (user_id)
    WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_candidates_lower_email
    ON candidates (LOWER(email));

CREATE INDEX IF NOT EXISTS idx_invites_candidate
    ON invites (candidate_id);
CREATE INDEX IF NOT EXISTS idx_cv_documents_user
    ON cv_documents (user_id);
CREATE INDEX IF NOT EXISTS idx_job_descriptions_user
    ON job_descriptions (user_id);
