-- ai-service claim ownership (infrastructure/idempotent_store.py).
-- Idempotent: safe on fresh initdb volumes and on upgraded databases.
--
-- Migration 36 added a claim lease (claim_expires_at). A worker whose lease
-- expired could still release or complete a claim another worker had taken
-- over in the meantime. Each claim now writes a random claim_token; release /
-- mark_processed only touch the row while it still carries the caller's token
-- (or no live claim at all). API Gateway rows never set it (NULL), so the
-- gateway's dedupe and TTL cleanup are unaffected.
ALTER TABLE processed_events
    ADD COLUMN IF NOT EXISTS claim_token VARCHAR(64);
