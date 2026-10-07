-- Admin-managed platform settings: TTS and STT parameters.
-- Replaces environment variables for all tunable audio pipeline parameters.
-- Values are loaded by ai-service on startup and refreshed every 60 s.

CREATE TABLE IF NOT EXISTS platform_settings (
    key         VARCHAR(120) PRIMARY KEY,
    value       TEXT        NOT NULL,
    group_name  VARCHAR(60) NOT NULL DEFAULT 'general',
    label       VARCHAR(200) NOT NULL DEFAULT '',
    description TEXT        NOT NULL DEFAULT '',
    type        VARCHAR(20) NOT NULL DEFAULT 'string'
                CHECK (type IN ('string', 'number', 'boolean', 'select')),
    options     JSONB,          -- non-null for type='select': [{"value":"x","label":"y"}]
    min_value   NUMERIC,        -- for type='number'
    max_value   NUMERIC,        -- for type='number'
    step        NUMERIC,        -- for type='number' slider granularity
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by  UUID REFERENCES users(id) ON DELETE SET NULL
);

COMMENT ON TABLE platform_settings IS
    'Admin-managed runtime configuration. Replaces TTS/STT env vars.';

-- ── TTS — VieNeu ─────────────────────────────────────────────────────────────
INSERT INTO platform_settings (key, value, group_name, label, description, type, options)
VALUES (
    'tts.provider',
    'vieneu',
    'tts_general',
    'TTS Provider',
    'Engine used for text-to-speech. "vieneu" is the recommended bilingual engine that handles both Vietnamese and English in one pass. "piper" is the offline fallback.',
    'select',
    '[{"value":"vieneu","label":"VieNeu v3.3.0 (bilingual, recommended)"},{"value":"piper","label":"Piper (offline fallback only)"}]'
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type)
VALUES (
    'tts.disabled',
    'false',
    'tts_general',
    'Disable TTS',
    'When enabled, text-to-speech is turned off entirely. Candidates see questions as text only. Use this if the voice engine is unavailable or for debugging.',
    'boolean'
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, options)
VALUES (
    'tts.vieneu.voice_vi',
    'Đoan Trang',
    'tts_vieneu',
    'Vietnamese voice',
    'The preset voice used for all interviews. VieNeu v3.3.0 handles both Vietnamese and English tech terms (React, Node.js, …) natively with the chosen voice.',
    'select',
    '[
        {"value":"Đoan Trang","label":"Đoan Trang — Nữ · Bắc · Tự nhiên (recommended)"},
        {"value":"Trúc Ly","label":"Trúc Ly — Nữ · Bắc · Tự nhiên"},
        {"value":"Ngọc Linh","label":"Ngọc Linh — Nữ · Bắc · Kể chuyện"},
        {"value":"Ngọc Trân","label":"Ngọc Trân — Nữ · Trung · Tự nhiên"},
        {"value":"Ngọc Huyền","label":"Ngọc Huyền — Nữ · Bắc · Tự nhiên"},
        {"value":"Mai Anh","label":"Mai Anh — Nữ · Bắc · Tin tức"},
        {"value":"Phạm Tuyên","label":"Phạm Tuyên — Nam · Bắc · Tự nhiên"},
        {"value":"Quang Sơn","label":"Quang Sơn — Nam · Trung · Tự nhiên"},
        {"value":"Thanh Bình","label":"Thanh Bình — Nam · Bắc · Kể chuyện"},
        {"value":"Minh Đức","label":"Minh Đức — Nam · Bắc · Tin tức"}
    ]'
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, options)
VALUES (
    'tts.vieneu.style_vi',
    'tu_nhien',
    'tts_vieneu',
    'Speaking style',
    'Delivery style of the interviewer voice. "tu_nhien" (natural) sounds conversational and warm. "tin_tuc" (news anchor) is more formal and faster. "ke_chuyen" (storytelling) is expressive.',
    'select',
    '[{"value":"tu_nhien","label":"Tự nhiên (conversational, recommended)"},{"value":"tin_tuc","label":"Tin tức (news anchor, faster)"},{"value":"ke_chuyen","label":"Kể chuyện (expressive)"}]'
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'tts.vieneu.silence_p',
    '0.20',
    'tts_vieneu',
    'Speaking pace (pause probability)',
    'Controls how much natural pause the engine inserts between phrases. Higher = more breathing room, slower pace. Lower = faster, more pressured delivery. Range 0.10–0.60. Default 0.35.',
    'number',
    0.10, 0.60, 0.05
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'tts.vieneu.temperature',
    '0.82',
    'tts_vieneu',
    'Voice expressiveness',
    'Controls how varied and natural the voice sounds. Lower (0.5–0.6) = calm, consistent. Higher (0.8–0.9) = more expressive, slight variation between utterances. Default 0.75.',
    'number',
    0.50, 0.95, 0.05
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, options)
VALUES (
    'tts.vieneu.precision',
    'int8',
    'tts_vieneu',
    'Model precision',
    'ONNX quantization level. "int8" is 4× smaller and ~1.6× faster with equivalent quality (recommended for CPU). "fp32" gives maximum vocoder fidelity but uses more memory and is slower.',
    'select',
    '[{"value":"int8","label":"int8 — fast, CPU-friendly (recommended)"},{"value":"fp32","label":"fp32 — maximum quality, slower"}]'
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'tts.vieneu.first_chunk_seconds',
    '0.80',
    'tts_vieneu',
    'First audio packet size (s)',
    'How many seconds of audio to buffer before sending the first packet to the browser. Smaller = lower perceived latency. Larger = fewer glitches on slow connections. Range 0.2–1.0 s.',
    'number',
    0.20, 1.00, 0.10
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'tts.vieneu.stream_chunk_seconds',
    '1.50',
    'tts_vieneu',
    'Streaming chunk size (s)',
    'Size of subsequent audio packets. Larger = fewer WAV seams and less stutter. Smaller = lower buffering latency. Range 0.5–3.0 s.',
    'number',
    0.50, 3.00, 0.25
) ON CONFLICT (key) DO NOTHING;

-- ── STT — Whisper/Silero ──────────────────────────────────────────────────────
INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.trailing_silence_seconds',
    '1.5',
    'stt_endpointing',
    'Trailing silence (s)',
    'How long the server waits after the last speech before committing the answer. Shorter = snappier turn-taking but may cut off slow speakers. Longer = more patient but adds latency. Range 0.4–2.0 s.',
    'number',
    0.40, 2.00, 0.10
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.max_utterance_seconds',
    '16',
    'stt_endpointing',
    'Max answer length (s)',
    'Hard cutoff for a single answer recording. If the candidate speaks longer than this, the utterance is forcefully committed. Increase for roles that need detailed answers.',
    'number',
    8, 60, 1
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.speech_rms',
    '350',
    'stt_sensitivity',
    'Speech detection floor (RMS)',
    'Minimum microphone energy level to classify audio as speech. Too low = ambient noise and hiss trigger the engine. Too high = quiet speakers are missed. Typical close-mic speech is 2000–8000.',
    'number',
    100, 2000, 50
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.infer_min_rms',
    '1000',
    'stt_sensitivity',
    'Whisper inference floor (RMS)',
    'Hard gate before the GPU/CPU transcription model runs. Audio below this is discarded without invoking Whisper. Prevents hallucinations from room noise. Keep above stt.speech_rms.',
    'number',
    200, 3000, 100
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.infer_min_vad_prob',
    '0.75',
    'stt_sensitivity',
    'Min VAD confidence to transcribe',
    'Silero VAD speech-probability threshold. The transcription model only runs when Silero is at least this confident that the window contains real speech. Higher = fewer hallucinations but may miss quiet or accented speech.',
    'number',
    0.40, 0.99, 0.05
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.no_speech_threshold',
    '0.72',
    'stt_quality',
    'No-speech reject threshold',
    'Whisper internal silence probability. Segments where Whisper itself is this confident there is no speech are discarded before they reach the transcript. Raised from 0.6 to cut silence hallucinations.',
    'number',
    0.40, 0.99, 0.05
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.entropy_threshold',
    '2.2',
    'stt_quality',
    'Token entropy gate',
    'Segments with token entropy above this are treated as gibberish and dropped. Tighter than the Whisper default (2.4) to suppress KENI/JEMI noise loops typical of interview mic setups.',
    'number',
    1.50, 3.00, 0.10
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.logprob_threshold',
    '-1.0',
    'stt_quality',
    'Segment confidence floor (log-prob)',
    'Minimum average log-probability for a transcribed segment to be kept. Closer to 0 = only high-confidence transcriptions. More negative = more permissive. Noise hallucinations score around -2.0 to -3.0.',
    'number',
    -3.00, -0.20, 0.10
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES (
    'stt.beam_size',
    '2',
    'stt_quality',
    'Whisper beam size (final)',
    'Beam search width for the final committed transcript. Larger = more accurate but slower (dominant CPU cost). 1 = greedy (fastest, slightly less accurate). Recommended: 2–5.',
    'number',
    1, 8, 1
) ON CONFLICT (key) DO NOTHING;

INSERT INTO platform_settings (key, value, group_name, label, description, type)
VALUES (
    'stt.force_language',
    'true',
    'stt_quality',
    'Force session language',
    'Lock Whisper decode to the session language (Vietnamese or English) for the entire stream. Prevents language drift on bilingual speech. Disable only for debugging mixed-language sessions.',
    'boolean'
) ON CONFLICT (key) DO NOTHING;
