-- HR onboarding, system question bank, bulk CV import (forward migration)

ALTER TABLE organizations
    ADD COLUMN IF NOT EXISTS email_domain VARCHAR(255);

CREATE INDEX IF NOT EXISTS idx_organizations_email_domain
    ON organizations(email_domain);

-- System vs organization question bank
-- (Canonical CREATE lives in 03; this block upgrades older volumes. 13 re-asserts CHECKs/indexes.)
ALTER TABLE question_bank_items
    ALTER COLUMN organization_id DROP NOT NULL;

ALTER TABLE question_bank_items
    ADD COLUMN IF NOT EXISTS scope VARCHAR(20) NOT NULL DEFAULT 'organization';

ALTER TABLE question_bank_items
    ADD COLUMN IF NOT EXISTS category VARCHAR(100);

ALTER TABLE question_bank_items
    ADD COLUMN IF NOT EXISTS difficulty VARCHAR(20);

-- Scope CHECK (named); 13 also ensures this idempotently.
ALTER TABLE question_bank_items
    DROP CONSTRAINT IF EXISTS question_bank_items_scope_check;
ALTER TABLE question_bank_items
    ADD CONSTRAINT question_bank_items_scope_check
        CHECK (scope IN ('system', 'organization'));

CREATE INDEX IF NOT EXISTS idx_question_bank_scope
    ON question_bank_items(scope);

CREATE INDEX IF NOT EXISTS idx_question_bank_tags
    ON question_bank_items USING GIN(tags);

-- Extend campaign question sources
ALTER TABLE campaign_questions DROP CONSTRAINT IF EXISTS campaign_questions_source_check;
ALTER TABLE campaign_questions
    ADD CONSTRAINT campaign_questions_source_check
    CHECK (source IN ('hr', 'cv_verify', 'system'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_campaign_questions_order
    ON campaign_questions(campaign_id, sort_order);

-- Bulk CV import tracking
CREATE TABLE IF NOT EXISTS cv_import_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    created_by UUID NOT NULL REFERENCES users(id),
    status VARCHAR(20) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'processing', 'completed', 'failed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cv_import_batches_campaign
    ON cv_import_batches(campaign_id);

CREATE TABLE IF NOT EXISTS cv_import_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id UUID NOT NULL REFERENCES cv_import_batches(id) ON DELETE CASCADE,
    campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    cv_document_id UUID REFERENCES cv_documents(id) ON DELETE SET NULL,
    original_filename VARCHAR(255),
    status VARCHAR(30) NOT NULL DEFAULT 'pending_upload'
        CHECK (status IN (
            'pending_upload', 'uploaded', 'extracting',
            'ready', 'needs_review', 'confirmed', 'failed', 'duplicate'
        )),
    extracted_email VARCHAR(255),
    extracted_full_name VARCHAR(255),
    extracted_phone VARCHAR(50),
    extracted_skills TEXT[] NOT NULL DEFAULT '{}',
    structured_preview JSONB NOT NULL DEFAULT '{}'::jsonb,
    candidate_id UUID REFERENCES candidates(id) ON DELETE SET NULL,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cv_import_items_batch
    ON cv_import_items(batch_id);

CREATE INDEX IF NOT EXISTS idx_cv_import_items_campaign
    ON cv_import_items(campaign_id);

-- Mark existing imported org questions as organization scope
UPDATE question_bank_items SET scope = 'organization' WHERE scope IS NULL OR scope = 'organization';
