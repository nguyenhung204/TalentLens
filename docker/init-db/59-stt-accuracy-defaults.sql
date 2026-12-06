-- Job 008 (STT accuracy): the final decode now really runs beam search, so the
-- default beam width moves 2 -> 5 (bench: TER_cs / WER down, final decode
-- +~80 ms). Only the previous shipped default is replaced: a value an
-- administrator already tuned is preserved. Idempotent.
UPDATE platform_settings SET value = '5'
 WHERE key = 'stt.beam_size' AND value = '2';
