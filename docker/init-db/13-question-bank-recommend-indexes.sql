-- =============================================================================
-- 13 — Question bank completeness + recommend indexes (idempotent)
-- Ensures existing volumes (created before canonical 03 definition) have every
-- column, CHECK, FK, and index the app expects. Safe to re-run.
-- =============================================================================

-- ── Columns (upgrade path from older 03 / partial 04) ────────────────────────
ALTER TABLE question_bank_items
    ALTER COLUMN organization_id DROP NOT NULL;

ALTER TABLE question_bank_items
    ADD COLUMN IF NOT EXISTS scope VARCHAR(20) NOT NULL DEFAULT 'organization';

ALTER TABLE question_bank_items
    ADD COLUMN IF NOT EXISTS category VARCHAR(100);

ALTER TABLE question_bank_items
    ADD COLUMN IF NOT EXISTS difficulty VARCHAR(20);

-- API inserts explicit NULL for omitted bilingual / expected-answer fields.
ALTER TABLE question_bank_items
    ALTER COLUMN question_text_vi DROP NOT NULL;
ALTER TABLE question_bank_items
    ALTER COLUMN expected_answer_en DROP NOT NULL;
ALTER TABLE question_bank_items
    ALTER COLUMN expected_answer_vi DROP NOT NULL;

UPDATE question_bank_items
SET scope = 'organization'
WHERE scope IS NULL OR (scope = '' AND organization_id IS NOT NULL);

UPDATE question_bank_items
SET scope = 'system'
WHERE organization_id IS NULL AND (scope IS NULL OR scope = '' OR scope = 'organization');

-- ── CHECK constraints ────────────────────────────────────────────────────────
ALTER TABLE question_bank_items
    DROP CONSTRAINT IF EXISTS question_bank_items_scope_check;
ALTER TABLE question_bank_items
    DROP CONSTRAINT IF EXISTS question_bank_scope_check;
ALTER TABLE question_bank_items
    ADD CONSTRAINT question_bank_items_scope_check
        CHECK (scope IN ('system', 'organization'));

ALTER TABLE question_bank_items
    DROP CONSTRAINT IF EXISTS question_bank_items_difficulty_check;
ALTER TABLE question_bank_items
    ADD CONSTRAINT question_bank_items_difficulty_check
        CHECK (
            difficulty IS NULL
            OR difficulty IN ('beginner', 'intermediate', 'advanced')
        );

ALTER TABLE question_bank_items
    DROP CONSTRAINT IF EXISTS question_bank_scope_org_ck;
ALTER TABLE question_bank_items
    ADD CONSTRAINT question_bank_scope_org_ck CHECK (
        (scope = 'system' AND organization_id IS NULL)
        OR (scope = 'organization' AND organization_id IS NOT NULL)
    );

-- ── Indexes (full set used by list / facets / JD recommend) ──────────────────
CREATE INDEX IF NOT EXISTS idx_question_bank_org
    ON question_bank_items(organization_id);

CREATE INDEX IF NOT EXISTS idx_question_bank_scope
    ON question_bank_items(scope);

CREATE INDEX IF NOT EXISTS idx_question_bank_tags
    ON question_bank_items USING GIN (tags);

CREATE INDEX IF NOT EXISTS idx_question_bank_category
    ON question_bank_items(category);

CREATE INDEX IF NOT EXISTS idx_question_bank_difficulty
    ON question_bank_items(difficulty);

-- Recommend: WHERE scope='system' ORDER BY created_at
CREATE INDEX IF NOT EXISTS idx_question_bank_scope_created
    ON question_bank_items(scope, created_at);

-- Recommend hot path: scope=system AND tags && $1
CREATE INDEX IF NOT EXISTS idx_question_bank_system_tags
    ON question_bank_items USING GIN (tags)
    WHERE scope = 'system';

-- ── Related lookup indexes used by campaign / invite flows ───────────────────
CREATE INDEX IF NOT EXISTS idx_invites_campaign_candidate
    ON invites(campaign_id, candidate_id);

-- ── rate_limit_config (kept; 03 no longer drops it — recreate if volume lost it)
CREATE TABLE IF NOT EXISTS rate_limit_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    endpoint_pattern VARCHAR(255) NOT NULL,
    max_requests INTEGER NOT NULL,
    window_seconds INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_config_pattern
    ON rate_limit_config(endpoint_pattern);
