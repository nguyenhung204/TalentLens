-- 50: HR hiring decision per interview report (shortlist | hold | reject).
-- Idempotent: safe on fresh initdb volumes and on upgraded databases.
--
-- The platform only ever *recommends*; the decision is always a person's.
-- Rows are append-only so a changed mind keeps its history (who, when, why);
-- the current decision of a session is its newest row. Audit rows reference
-- the decision id only, the free-text note stays in this table.

CREATE TABLE IF NOT EXISTS hr_decisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    decision VARCHAR(16) NOT NULL CHECK (decision IN ('shortlist', 'hold', 'reject')),
    note TEXT,
    decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hr_decisions_session
    ON hr_decisions (session_id, decided_at DESC);

COMMENT ON TABLE hr_decisions IS
    'Append-only HR decisions on a completed interview; newest row per session is current.';
