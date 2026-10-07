-- Give candidates a natural pause before endpointing and make the proctor less choppy.
-- Preserve any value explicitly tuned by an administrator.
UPDATE platform_settings
SET value = '1.5'
WHERE key = 'stt.trailing_silence_seconds' AND value = '0.9';

UPDATE platform_settings
SET value = '0.20'
WHERE key = 'tts.vieneu.silence_p' AND value = '0.35';
