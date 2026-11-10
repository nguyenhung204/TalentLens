-- 56: indexes for the HR read model (/hr/* lists, campaign groups, dashboard).
-- Idempotent (IF NOT EXISTS); plain CREATE INDEX because migrations run inside
-- one transaction (no CONCURRENTLY, see docker/MIGRATIONS.md).

-- "Latest invite of (campaign, candidate)" LATERAL used by every candidate row.
-- Before this only idx_invites_campaign existed, so each row rescanned the
-- campaign's invites.
CREATE INDEX IF NOT EXISTS idx_invites_campaign_candidate_created
    ON invites (campaign_id, candidate_id, created_at DESC);

-- Mail history of one organization filtered by campaign, newest first.
CREATE INDEX IF NOT EXISTS idx_email_deliveries_org_campaign_created
    ON email_deliveries (organization_id, campaign_id, created_at DESC);

-- Latest completed session of (campaign, candidate): fit band, stage, funnel.
CREATE INDEX IF NOT EXISTS idx_interview_sessions_campaign_candidate_completed
    ON interview_sessions (campaign_id, candidate_id, completed_at DESC)
    WHERE status = 'completed';
