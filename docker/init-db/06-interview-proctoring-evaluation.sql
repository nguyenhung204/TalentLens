-- Interview proctoring, checkpoint/resume, media manifest, deferred evaluation

-- Session lifecycle & attempt tracking
ALTER TABLE interview_sessions
    ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3,
    ADD COLUMN IF NOT EXISTS current_question_index INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS media_manifest_revision INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_interrupt_reason TEXT;

-- Expand status values (no strict enum — application enforced)
COMMENT ON COLUMN interview_sessions.status IS
    'created|interviewing|paused|awaiting_media|evaluating|completed|forfeited|media_failed|evaluation_failed|system_failed';

-- Prevent duplicate answers per question
CREATE UNIQUE INDEX IF NOT EXISTS idx_interview_qa_session_question
    ON interview_qa (session_id, question_index);

-- Interrupt / violation events
CREATE TABLE IF NOT EXISTS session_interrupt_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    attempt_number INTEGER NOT NULL,
    question_index INTEGER NOT NULL DEFAULT 0,
    reasons TEXT[] NOT NULL DEFAULT '{}',
    client_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_session_interrupt_events_session
    ON session_interrupt_events (session_id, created_at DESC);

-- Technical browser telemetry (tab hide, fullscreen exit, etc.)
CREATE TABLE IF NOT EXISTS technical_media_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    question_index INTEGER NOT NULL DEFAULT 0,
    event_type VARCHAR(50) NOT NULL,
    value_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_technical_media_events_session
    ON technical_media_events (session_id, created_at);

-- Upload reservations (server-side verify before trusting client paths)
CREATE TABLE IF NOT EXISTS media_upload_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    media_type VARCHAR(20) NOT NULL CHECK (media_type IN ('audio', 'video', 'screen', 'tts')),
    question_index INTEGER NOT NULL DEFAULT 0,
    chunk_index INTEGER NOT NULL DEFAULT 0,
    minio_path VARCHAR(500) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'uploaded', 'verified', 'failed')),
    byte_size BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    verified_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_media_upload_reservations_session
    ON media_upload_reservations (session_id, media_type, chunk_index);

-- Session media manifest (versioned aggregate)
CREATE TABLE IF NOT EXISTS session_media_manifests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 1,
    manifest JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_complete BOOLEAN NOT NULL DEFAULT FALSE,
    finalized_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, revision)
);

-- Deferred evaluation runs
CREATE TABLE IF NOT EXISTS evaluation_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'completed', 'failed')),
    checkpoint_index INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_evaluation_runs_session
    ON evaluation_runs (session_id, created_at DESC);

-- Per-question evaluation results (batch post-interview)
CREATE TABLE IF NOT EXISTS evaluation_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id UUID NOT NULL REFERENCES evaluation_runs(id) ON DELETE CASCADE,
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    question_index INTEGER NOT NULL,
    score DECIMAL(3,1),
    feedback JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, question_index)
);

-- Technical video analysis report (separate from competence score)
CREATE TABLE IF NOT EXISTS technical_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    face_present_ratio DECIMAL(5,4),
    camera_coverage_ratio DECIMAL(5,4),
    tab_switch_count INTEGER NOT NULL DEFAULT 0,
    fullscreen_exit_count INTEGER NOT NULL DEFAULT 0,
    screen_share_stop_count INTEGER NOT NULL DEFAULT 0,
    observations JSONB NOT NULL DEFAULT '[]'::jsonb,
    disclaimer TEXT NOT NULL DEFAULT 'Technical observations only — not a judgment of personality, honesty, or confidence.',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id)
);
