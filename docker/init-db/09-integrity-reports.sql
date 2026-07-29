-- Integrity scorecard for soft anti-cheat (vision + cadence + voice biometrics)

CREATE TABLE IF NOT EXISTS integrity_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    final_trust_score DECIMAL(4,3) NOT NULL DEFAULT 1.0,
    integrity_tag VARCHAR(16) NOT NULL DEFAULT 'GREEN'
        CHECK (integrity_tag IN ('GREEN', 'YELLOW', 'RED')),
    vision_telemetry JSONB NOT NULL DEFAULT '{}'::jsonb,
    voice_biometrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    behavioral_cadence JSONB NOT NULL DEFAULT '{}'::jsonb,
    action_taken VARCHAR(64) NOT NULL DEFAULT 'NONE',
    scorecard JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id)
);

CREATE INDEX IF NOT EXISTS idx_integrity_reports_tag
    ON integrity_reports (integrity_tag);
