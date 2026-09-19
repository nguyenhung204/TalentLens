-- Migration: update tts.vieneu.first_chunk_seconds to 0.80 for streaming stability
-- Context: 0.50s forced the frontend to wait for the second packet because the Web Audio jitter buffer
-- starts at 0.60s. Updating to 0.80s clears the prebuffer immediately, eliminating the first stutter.

UPDATE platform_settings
SET value = '0.80'
WHERE key = 'tts.vieneu.first_chunk_seconds' AND value = '0.50';