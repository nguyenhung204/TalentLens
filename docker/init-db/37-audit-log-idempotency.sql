-- 37: idempotent audit log writes from workflow-service (WriteAuditLog).
--
-- A Temporal activity retry can repeat an INSERT whose first attempt already
-- committed. WriteAuditLog now sends a key per workflow run
-- ("<workflowId>:<runId>") and inserts with ON CONFLICT DO NOTHING against
-- this partial unique index. Rows written by other producers keep a NULL key
-- and are unaffected. Safe to re-run.

ALTER TABLE audit_logs
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS ux_audit_logs_idempotency_key
    ON audit_logs (idempotency_key)
    WHERE idempotency_key IS NOT NULL;
