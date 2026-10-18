-- 45: admin operations console (DLQ triage + audit log browsing).
--
-- event_dead_letters becomes the single place where an operator sees every
-- parked event: the gateway's own fallback rows, failed outbox rows and the
-- `<topic>.dlq` Kafka records archived by the gateway DLQ archiver (source
-- 'kafka.dlq', event_id '<dlq-topic>:<partition>:<offset>' so a redelivered
-- record never creates a second row). Resolution is explicit: who replayed or
-- discarded the event, why, and how many times it was replayed.
-- Safe to re-run.

ALTER TABLE event_dead_letters
    ADD COLUMN IF NOT EXISTS resolution VARCHAR(16),
    ADD COLUMN IF NOT EXISTS resolved_by UUID,
    ADD COLUMN IF NOT EXISTS resolution_note TEXT,
    ADD COLUMN IF NOT EXISTS replay_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_replayed_at TIMESTAMPTZ,
    -- Kafka DLQ archive metadata (NULL for outbox / gateway fallback rows).
    ADD COLUMN IF NOT EXISTS origin_service VARCHAR(64),
    ADD COLUMN IF NOT EXISTS original_event_id VARCHAR(255),
    ADD COLUMN IF NOT EXISTS message_key TEXT,
    ADD COLUMN IF NOT EXISTS headers JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'event_dead_letters_resolution_check'
    ) THEN
        ALTER TABLE event_dead_letters
            ADD CONSTRAINT event_dead_letters_resolution_check
            CHECK (resolution IS NULL OR resolution IN ('replayed', 'discarded'));
    END IF;
END $$;

-- Admin list: newest first, optionally per topic / source.
CREATE INDEX IF NOT EXISTS idx_event_dead_letters_failed_at
    ON event_dead_letters (failed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_event_dead_letters_topic_failed
    ON event_dead_letters (topic, failed_at DESC);

-- Audit log browsing: keyset pagination over (created_at, id) plus the
-- actor / action filters of the admin console.
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_id
    ON audit_logs (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created
    ON audit_logs (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created
    ON audit_logs (actor_user_id, created_at DESC);
