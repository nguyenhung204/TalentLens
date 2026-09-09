-- Existing installations keep administrator choices. Only lift the historical
-- default slightly so the natural VieNeu preset has conversational intonation.
UPDATE platform_settings
SET value = '0.82'
WHERE key = 'tts.vieneu.temperature'
  AND value = '0.75';
