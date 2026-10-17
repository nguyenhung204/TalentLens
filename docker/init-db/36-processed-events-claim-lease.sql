-- ai-service idempotency claims (infrastructure/idempotent_store.py).
-- Idempotent: safe on fresh initdb volumes and on upgraded databases.
--
-- A processed_events row whose claim_expires_at IS NULL is a completed mark;
-- this is how every existing row (and every API Gateway row) already looks,
-- so the gateway's dedupe and TTL cleanup are unaffected. ai-service inserts a
-- row with claim_expires_at = NOW() + lease BEFORE running a handler (atomic
-- INSERT ... ON CONFLICT ... RETURNING) and clears it when the handler
-- finishes, so two consumers can never both process one event, and a crashed
-- worker's claim expires instead of blocking the event forever.
ALTER TABLE processed_events
    ADD COLUMN IF NOT EXISTS claim_expires_at TIMESTAMPTZ;
