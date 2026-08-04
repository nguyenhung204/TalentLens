-- HR Campaign / Workspace schema (Phase 1 pivot)
-- Organizations, campaigns, candidates, invites, question bank, media, consents

-- Keep rate_limit_config from 01-schema.sql — api-gateway RateLimitService still loads it.
-- (Redis enforces the window; Postgres holds endpoint patterns / limits.)

CREATE TABLE IF NOT EXISTS organizations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(255) UNIQUE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organization_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL CHECK (role IN ('owner', 'hr')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_org_members_user ON organization_members(user_id);

CREATE TABLE IF NOT EXISTS candidates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    full_name VARCHAR(255) NOT NULL,
    phone VARCHAR(50),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, email)
);

CREATE INDEX IF NOT EXISTS idx_candidates_org ON candidates(organization_id);

CREATE TABLE IF NOT EXISTS campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    job_description_id UUID REFERENCES job_descriptions(id) ON DELETE SET NULL,
    company_context TEXT NOT NULL DEFAULT '',
    language_preference VARCHAR(2) NOT NULL DEFAULT 'en'
        CHECK (language_preference IN ('en', 'vi')),
    expires_at TIMESTAMPTZ,
    status VARCHAR(20) NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'published', 'closed')),
    screen_record_optional BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_campaigns_org ON campaigns(organization_id);

CREATE TABLE IF NOT EXISTS campaign_candidates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    candidate_id UUID NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
    cv_document_id UUID REFERENCES cv_documents(id) ON DELETE SET NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'EXPIRED', 'REVOKED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (campaign_id, candidate_id)
);

-- Canonical question bank (system + organization). Forward ALTERs in 04/13 are idempotent.
CREATE TABLE IF NOT EXISTS question_bank_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    scope VARCHAR(20) NOT NULL DEFAULT 'organization'
        CHECK (scope IN ('system', 'organization')),
    question_text_en TEXT NOT NULL DEFAULT '',
    -- Nullable: API / import may insert explicit NULL when VI/expected answer omitted.
    question_text_vi TEXT,
    expected_answer_en TEXT,
    expected_answer_vi TEXT,
    tags TEXT[] NOT NULL DEFAULT '{}',
    category VARCHAR(100),
    difficulty VARCHAR(20)
        CHECK (
            difficulty IS NULL
            OR difficulty IN ('beginner', 'intermediate', 'advanced')
        ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT question_bank_scope_org_ck CHECK (
        (scope = 'system' AND organization_id IS NULL)
        OR (scope = 'organization' AND organization_id IS NOT NULL)
    )
);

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
CREATE INDEX IF NOT EXISTS idx_question_bank_scope_created
    ON question_bank_items(scope, created_at);
CREATE INDEX IF NOT EXISTS idx_question_bank_system_tags
    ON question_bank_items USING GIN (tags)
    WHERE scope = 'system';

CREATE TABLE IF NOT EXISTS campaign_questions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    question_bank_item_id UUID REFERENCES question_bank_items(id) ON DELETE SET NULL,
    question_text TEXT NOT NULL,
    expected_answer TEXT NOT NULL DEFAULT '',
    language VARCHAR(2) NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'vi')),
    source VARCHAR(20) NOT NULL DEFAULT 'hr'
        CHECK (source IN ('hr', 'cv_verify')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    rubric JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_campaign_questions_campaign
    ON campaign_questions(campaign_id, sort_order);

CREATE TABLE IF NOT EXISTS invites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    candidate_id UUID NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
    token VARCHAR(64) UNIQUE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'EXPIRED', 'REVOKED')),
    expires_at TIMESTAMPTZ NOT NULL,
    session_id UUID REFERENCES interview_sessions(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    consumed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_invites_token ON invites(token);
CREATE INDEX IF NOT EXISTS idx_invites_campaign ON invites(campaign_id);

CREATE TABLE IF NOT EXISTS consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mic BOOLEAN NOT NULL DEFAULT FALSE,
    camera BOOLEAN NOT NULL DEFAULT FALSE,
    screen BOOLEAN NOT NULL DEFAULT FALSE,
    llm_processing BOOLEAN NOT NULL DEFAULT FALSE,
    retention_days INTEGER NOT NULL DEFAULT 90,
    accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, user_id)
);

CREATE TABLE IF NOT EXISTS interview_media (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    question_index INTEGER NOT NULL DEFAULT 0,
    media_type VARCHAR(20) NOT NULL CHECK (media_type IN ('audio', 'video', 'screen', 'tts')),
    minio_path VARCHAR(500) NOT NULL,
    start_ms INTEGER NOT NULL DEFAULT 0,
    end_ms INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_interview_media_session
    ON interview_media(session_id, question_index);

-- Observable signals only (no personality / confidence scoring)
CREATE TABLE IF NOT EXISTS observable_signals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    question_index INTEGER NOT NULL DEFAULT 0,
    signal_type VARCHAR(50) NOT NULL,
    value_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_observable_signals_session
    ON observable_signals(session_id, question_index);

-- Ownership pivot: CV / sessions can belong to org + candidate + campaign
ALTER TABLE cv_documents
    ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS candidate_id UUID REFERENCES candidates(id) ON DELETE SET NULL;

ALTER TABLE interview_sessions
    ADD COLUMN IF NOT EXISTS campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS candidate_id UUID REFERENCES candidates(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS invite_id UUID REFERENCES invites(id) ON DELETE SET NULL;

ALTER TABLE interview_qa
    ADD COLUMN IF NOT EXISTS answer_summary TEXT,
    ADD COLUMN IF NOT EXISTS semantic_match JSONB,
    ADD COLUMN IF NOT EXISTS expected_answer_fit VARCHAR(30),
    ADD COLUMN IF NOT EXISTS video_segment_id UUID REFERENCES interview_media(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS question_source VARCHAR(20) DEFAULT 'hr';

CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID,
    actor_user_id UUID,
    action VARCHAR(100) NOT NULL,
    entity_type VARCHAR(100) NOT NULL,
    entity_id UUID,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_org_created
    ON audit_logs(organization_id, created_at DESC);
