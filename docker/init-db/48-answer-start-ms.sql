-- 48: real answer start on the recording clock (ms since recording began,
-- proctor pauses excluded — the same clock as interview_media tts rows).
-- The browser samples it when the mic opens for the answer turn and sends it
-- with the answer submission; the Kafka receipt promotes it to interview_qa.
-- Rich-media chapters and the integrity echo exclusion anchor the answer WAV
-- here instead of the first 10 s chunk tagged with the question.
-- NULL on old rows: readers fall back to the chunk/TTS-derived estimate.
-- Safe to re-run.

ALTER TABLE interview_answer_submissions
    ADD COLUMN IF NOT EXISTS answer_start_ms BIGINT;

ALTER TABLE interview_qa
    ADD COLUMN IF NOT EXISTS answer_start_ms BIGINT;
