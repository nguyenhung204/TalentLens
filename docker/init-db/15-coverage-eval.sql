-- Holistic coverage matrix + persisted expected_concepts for HR report.

ALTER TABLE interview_qa
    ADD COLUMN IF NOT EXISTS expected_concepts JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE interview_sessions
    ADD COLUMN IF NOT EXISTS coverage_json JSONB;

COMMENT ON COLUMN interview_qa.expected_concepts IS
    'Campaign/bank concept list extracted at question generation (cap ~8).';
COMMENT ON COLUMN interview_sessions.coverage_json IS
    'Session-level Evidence Hunter coverage matrix (covered|vague|missing + quotes).';
