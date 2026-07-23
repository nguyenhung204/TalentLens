-- Snapshot interview questions onto invites so HR can edit campaign questions
-- after publish without changing already-sent invite links.

ALTER TABLE invites
    ADD COLUMN IF NOT EXISTS questions_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN invites.questions_snapshot IS
  'Frozen campaign_questions at invite generation time (sort_order ASC).';
