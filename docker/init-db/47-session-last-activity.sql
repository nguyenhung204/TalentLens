-- 47: last observed candidate activity on a live interview session.
-- The realtime gateway bumps it (throttled, ~once a minute per session) on
-- session:join, audio chunks and disconnect. The abandoned-session reaper in
-- api-gateway closes interviewing/paused sessions idle past their named
-- thresholds (reason 'abandoned_timeout'). NULL on old rows: the reaper falls
-- back to GREATEST(last_activity_at, paused_at, started_at, created_at).
-- Safe to re-run.

ALTER TABLE interview_sessions
    ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;

-- Reaper scan: only the two live states it closes, oldest activity first.
CREATE INDEX IF NOT EXISTS idx_interview_sessions_live_activity
    ON interview_sessions (status, last_activity_at)
    WHERE status IN ('interviewing', 'paused');

-- Server-side endpointing guard (ai-service StreamConfig.idle_finalize_seconds):
-- a pending utterance is committed when no audio chunk arrives for this long.
INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.idle_finalize_ms',
    '1800',
    'stt_endpointing',
    'Idle finalize (ms)',
    'If the browser stops sending audio mid-sentence (network blip, throttled tab), the server commits the pending sentence after this many milliseconds without audio, as if silence had been heard. 0 disables. Range 0–5000 ms.',
    'number',
    0, 5000, 100
) ON CONFLICT (key) DO NOTHING;
