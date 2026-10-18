-- Round 4 (R4-T3): episodic proctoring evidence, session capture flags,
-- typed media reservations and chapter speaker attribution.
-- Idempotent: safe on fresh initdb volumes and on upgraded databases.
--
-- Proctoring signals are evidence for a human reviewer, never an automated
-- verdict (GDPR Art.22 / PDP Law 91/2025 + Decree 356/2025).

CREATE TABLE IF NOT EXISTS proctoring_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    -- Client-generated idempotency key (episode id); server events use a
    -- deterministic "srv:" key so a re-run audit replaces rather than duplicates.
    client_event_id TEXT,
    source TEXT NOT NULL DEFAULT 'client'
        CHECK (source IN ('client', 'server')),
    type TEXT NOT NULL CHECK (type IN (
        'face_missing', 'multiple_faces', 'looking_away', 'low_light',
        'tab_hidden', 'window_blur', 'fullscreen_exit',
        'mic_muted', 'mic_ended', 'camera_ended', 'screen_ended',
        'copy_paste', 'low_input_level', 'second_voice', 'capture_flag'
    )),
    severity TEXT NOT NULL DEFAULT 'info'
        CHECK (severity IN ('info', 'warning', 'critical')),
    -- ms since the camera recording epoch (same clock as the PiP timeline).
    -- NULL only for server events whose position on that clock is unknown.
    started_at_ms INTEGER CHECK (started_at_ms IS NULL OR started_at_ms >= 0),
    ended_at_ms INTEGER,
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    question_index INTEGER,
    evidence_object_key TEXT,
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, client_event_id)
);

CREATE INDEX IF NOT EXISTS idx_proctoring_events_session_start
    ON proctoring_events (session_id, started_at_ms);
CREATE INDEX IF NOT EXISTS idx_proctoring_events_session_created
    ON proctoring_events (session_id, created_at);

-- Session-level capture limitations reported by the browser
-- (screen_capture_unavailable, fullscreen_unavailable, screen_surface_unverified,
-- vision_unavailable, ...) and the wall-clock camera recording epoch.
ALTER TABLE interview_sessions
    ADD COLUMN IF NOT EXISTS capture_flags TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS recording_started_at TIMESTAMPTZ;

-- Declared upload type so the server can name the object (.webm/.mp4/.jpg)
-- and check the stored object matches what was reserved.
ALTER TABLE media_upload_reservations
    ADD COLUMN IF NOT EXISTS content_type VARCHAR(100);

-- proctor_snapshot: JPEG evidence frames (<= 200 KB) for proctoring events.
-- They are reserved/verified like media chunks but never enter the manifest.
ALTER TABLE media_upload_reservations
  DROP CONSTRAINT IF EXISTS media_upload_reservations_media_type_check;
ALTER TABLE media_upload_reservations
  ADD CONSTRAINT media_upload_reservations_media_type_check
  CHECK (media_type IN ('audio', 'video', 'screen', 'tts', 'proctor_snapshot'));

-- Speaker attribution for transcript chapters ('ai' = TTS window, else candidate).
ALTER TABLE interview_sentence_chapters
    ADD COLUMN IF NOT EXISTS speaker VARCHAR(16);
ALTER TABLE interview_sentence_chapters
  DROP CONSTRAINT IF EXISTS interview_sentence_chapters_speaker_check;
ALTER TABLE interview_sentence_chapters
  ADD CONSTRAINT interview_sentence_chapters_speaker_check
  CHECK (speaker IS NULL OR speaker IN ('ai', 'candidate'));
