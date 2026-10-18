-- 44: HR transcript corrections + on-demand re-evaluation (round 4, T4).
-- Idempotent: safe on fresh initdb volumes and on upgraded databases.
--
-- HR may correct a misheard answer. The original text is never lost: every
-- edit appends a row holding the text it replaced, so the first row of a
-- question is the original STT output. Audit rows reference the correction
-- id only (transcript text stays out of audit_logs payloads).

CREATE TABLE IF NOT EXISTS transcript_corrections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    question_index INTEGER NOT NULL,
    previous_text TEXT,
    corrected_text TEXT NOT NULL,
    reason TEXT NOT NULL,
    corrected_by UUID REFERENCES users(id) ON DELETE SET NULL,
    corrected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transcript_corrections_session
    ON transcript_corrections (session_id, question_index, corrected_at);

ALTER TABLE interview_qa
    ADD COLUMN IF NOT EXISTS answer_text_corrected_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS answer_text_corrected_by UUID REFERENCES users(id) ON DELETE SET NULL;

-- Latest correction time; the report "needs re-evaluation" while it is newer
-- than the start of the last completed re-evaluation run.
ALTER TABLE interview_sessions
    ADD COLUMN IF NOT EXISTS transcript_corrected_at TIMESTAMPTZ;

-- Re-evaluation reuses evaluation_runs (status pending|running|completed|failed).
-- run_trigger tells workflow closeout runs apart from HR-requested ones.
ALTER TABLE evaluation_runs
    ADD COLUMN IF NOT EXISTS run_trigger VARCHAR(30) NOT NULL DEFAULT 'workflow',
    ADD COLUMN IF NOT EXISTS requested_by UUID REFERENCES users(id) ON DELETE SET NULL;

-- At most one running evaluation per session: the database, not the UI,
-- guarantees that a double click cannot start two LLM passes.
CREATE UNIQUE INDEX IF NOT EXISTS ux_evaluation_runs_session_running
    ON evaluation_runs (session_id)
    WHERE status = 'running';

COMMENT ON TABLE transcript_corrections IS
    'Append-only HR transcript edits; previous_text of the first row is the original STT text.';
COMMENT ON COLUMN evaluation_runs.run_trigger IS
    'workflow (interview closeout) | re_evaluation (HR/admin request after transcript edits).';
