-- R4-T2 (migration 42): quiet-speaker STT tuning, admin-tunable Silero VAD,
-- repetition filter N, confidence flag thresholds. Idempotent.
-- Value changes only replace the previous shipped default, so a value an
-- administrator already tuned is preserved.

-- Endpointing: silence floor must not exceed the speech floor (was 500 > 350,
-- which made soft speech count as "silence" and forced a final mid-answer).
UPDATE platform_settings SET value = '300'
 WHERE key = 'stt.silence_rms' AND value = '500';
UPDATE platform_settings
   SET description = 'Audio below this level counts as trailing silence for endpointing. Must be ≤ stt.speech_rms (the engine clamps it).'
 WHERE key = 'stt.silence_rms';

-- Whisper inference floor: 1000 (-30 dBFS) dropped quiet speakers entirely.
UPDATE platform_settings SET value = '350'
 WHERE key = 'stt.infer_min_rms' AND value = '1000';
UPDATE platform_settings
   SET description = 'Hard gate before the transcription model runs. 350 (≈ -39 dBFS) keeps quiet / far-mic speakers; room noise is filtered by Silero VAD and the hallucination blocklist.',
       min_value = 100
 WHERE key = 'stt.infer_min_rms';

-- Weak-signal gate: 0.90 skipped soft speech at -30..-25 dBFS.
UPDATE platform_settings SET value = '0.80'
 WHERE key = 'stt.weak_signal_min_vad_prob' AND value = '0.90';

-- compression_ratio is now computed by the engine (zlib on the text) and only
-- flags a segment lowConfidence (repetition-loop suspicion); never a drop gate.
UPDATE platform_settings SET value = '2.4'
 WHERE key = 'stt.compression_ratio_threshold' AND value = '1.9';
UPDATE platform_settings
   SET description = 'Segments whose text compression ratio exceeds this are marked low-confidence in the report (likely repetition loop). Does not drop text.',
       group_name = 'stt_quality'
 WHERE key = 'stt.compression_ratio_threshold';

UPDATE platform_settings
   SET description = 'Segments below this average log-probability are dropped only when their audio is silent; otherwise the text is kept and marked low-confidence for the reviewer.'
 WHERE key = 'stt.logprob_threshold';

-- No-op settings removed: whisper.cpp has no no_speech_prob per segment and
-- partials are always greedy (beam 1).
DELETE FROM platform_settings
 WHERE key IN ('stt.segment_no_speech_reject', 'stt.partial_beam_size');

INSERT INTO platform_settings (key, value, group_name, label, description, type, min_value, max_value, step)
VALUES
    ('stt.low_confidence_logprob', '-0.8', 'stt_quality',
     'Low-confidence flag (log-prob)',
     'Kept segments with average log-probability below this are underlined in the report as "may be misheard".',
     'number', -3.00, -0.10, 0.05),
    ('stt.repetition_max_repeat', '3', 'stt_quality',
     'Repetition loop length',
     'A word or word pair repeated this many times in a row is treated as a decode loop. Vietnamese reduplication ("rất rất", "từ từ") is allowed one extra repeat.',
     'number', 2, 6, 1),
    ('stt.vad_threshold', '0.55', 'stt_sensitivity',
     'Silero VAD threshold',
     'Speech probability used to find speech regions before decoding. Lower = catches softer speech, but more noise reaches the model.',
     'number', 0.20, 0.90, 0.05),
    ('stt.vad_min_speech_duration_ms', '250', 'stt_sensitivity',
     'Silero min speech (ms)',
     'Speech regions shorter than this are ignored.',
     'number', 50, 1000, 50),
    ('stt.vad_min_silence_duration_ms', '400', 'stt_sensitivity',
     'Silero min silence (ms)',
     'Gap needed to split two speech regions.',
     'number', 100, 2000, 50),
    ('stt.vad_speech_pad_ms', '600', 'stt_sensitivity',
     'Silero speech padding (ms)',
     'Audio kept around each speech region (capped at 600 ms).',
     'number', 0, 600, 50)
ON CONFLICT (key) DO NOTHING;
