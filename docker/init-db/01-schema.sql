-- Interview Platform Database Schema
-- Owned by the API Gateway service

-- Dedicated PostgreSQL user for Temporal (needs CREATEDB to provision its own schemas)
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'temporal') THEN
    CREATE USER temporal WITH PASSWORD 'temporal_secret' CREATEDB;
  END IF;
END $$;

-- Users and Authentication
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    roles TEXT[] NOT NULL DEFAULT '{candidate}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Refresh tokens are NOT stored in PostgreSQL. They live in Redis under
-- `refresh_token:<sha256>` keys, where the Redis TTL enforces expiry and
-- rotation deletes them on use. See api-gateway/src/auth/refresh-token.store.ts

-- User Profiles
CREATE TABLE profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    full_name VARCHAR(255) NOT NULL,
    phone VARCHAR(50),
    bio TEXT,
    skills TEXT[],
    experience_years INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- CV Documents
CREATE TABLE cv_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    minio_path VARCHAR(500) NOT NULL,
    original_filename VARCHAR(255),
    file_size BIGINT NOT NULL,
    upload_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processing_status VARCHAR(50) NOT NULL DEFAULT 'pending',
    structured_data JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Job Descriptions
CREATE TABLE job_descriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    title VARCHAR(255) NOT NULL,
    description_text TEXT NOT NULL,
    analysis_status VARCHAR(50) NOT NULL DEFAULT 'pending',
    competencies JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Interview Sessions
CREATE TABLE interview_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    job_description_id UUID NOT NULL REFERENCES job_descriptions(id),
    cv_document_id UUID REFERENCES cv_documents(id),
    language_preference VARCHAR(2) NOT NULL DEFAULT 'en' CHECK (language_preference IN ('en', 'vi')),
    status VARCHAR(50) NOT NULL DEFAULT 'created',
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    duration_seconds INTEGER,
    overall_score DECIMAL(3,1),
    summary JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Interview Questions and Answers
CREATE TABLE interview_qa (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    question_index INTEGER NOT NULL,
    question_text TEXT NOT NULL,
    answer_text TEXT,
    answer_audio_path VARCHAR(500),
    score DECIMAL(3,1),
    feedback JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Rate Limiting Configuration
CREATE TABLE rate_limit_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    endpoint_pattern VARCHAR(255) NOT NULL,
    max_requests INTEGER NOT NULL,
    window_seconds INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Transactional Outbox
CREATE TABLE outbox_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    aggregate_type VARCHAR(100) NOT NULL,
    aggregate_id UUID NOT NULL,
    event_type VARCHAR(100) NOT NULL,
    topic VARCHAR(255) NOT NULL,
    payload JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    retry_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for efficient polling by the Outbox Relay Worker
CREATE INDEX idx_outbox_events_status_next_attempt ON outbox_events (status, next_attempt_at, created_at)
    WHERE status = 'pending';

-- Processed Events (idempotent consumer deduplication)
CREATE TABLE processed_events (
    event_id VARCHAR(255) PRIMARY KEY,
    topic VARCHAR(255) NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for TTL-based cleanup of old processed events
CREATE INDEX idx_processed_events_processed_at ON processed_events (processed_at);

-- CV Analysis Results (stored by AI Service, read by API Gateway)
CREATE TABLE IF NOT EXISTS cv_analysis_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    file_id UUID NOT NULL,
    language VARCHAR(2) NOT NULL DEFAULT 'en',
    analysis_data JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, file_id, language)
);

-- Job Roles (role detection + focus areas for CV analysis)
CREATE TABLE IF NOT EXISTS job_roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_id TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    domain TEXT NOT NULL DEFAULT '',
    keywords TEXT[] NOT NULL DEFAULT '{}',
    focus_areas TEXT NOT NULL DEFAULT '',
    required_skills TEXT[] NOT NULL DEFAULT '{}',
    preferred_skills TEXT[] NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'custom',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_job_roles_domain ON job_roles(domain);
CREATE INDEX IF NOT EXISTS idx_job_roles_keywords ON job_roles USING GIN(keywords);
