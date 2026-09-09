-- Make retry scheduling explicit. The original retry query derived its delay from
-- created_at, which makes an old failed event eligible again on every poll.
ALTER TABLE outbox_events
    ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;

UPDATE outbox_events
SET next_attempt_at = COALESCE(next_attempt_at, created_at, NOW())
WHERE next_attempt_at IS NULL;

ALTER TABLE outbox_events
    ALTER COLUMN next_attempt_at SET DEFAULT NOW(),
    ALTER COLUMN next_attempt_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_outbox_events_status_next_attempt
    ON outbox_events (status, next_attempt_at, created_at)
    WHERE status = 'pending';
