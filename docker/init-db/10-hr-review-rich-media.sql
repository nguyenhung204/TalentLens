-- HR Review Rich: sentence chapters (word-level STT) + stitched PiP playback

CREATE TABLE IF NOT EXISTS interview_sentence_chapters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    question_index INTEGER NOT NULL DEFAULT 0,
    sentence_index INTEGER NOT NULL DEFAULT 0,
    start_ms INTEGER NOT NULL DEFAULT 0,
    end_ms INTEGER NOT NULL DEFAULT 0,
    sentence_text TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, question_index, sentence_index)
);

CREATE INDEX IF NOT EXISTS idx_sentence_chapters_session
    ON interview_sentence_chapters (session_id, start_ms);

CREATE TABLE IF NOT EXISTS interview_pip_media (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    minio_path VARCHAR(500) NOT NULL,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(32) NOT NULL DEFAULT 'ready'
        CHECK (status IN ('pending', 'ready', 'failed')),
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id)
);

CREATE INDEX IF NOT EXISTS idx_pip_media_session
    ON interview_pip_media (session_id);
