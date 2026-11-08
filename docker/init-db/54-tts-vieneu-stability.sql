-- VieNeu is an autoregressive (LLM-style) TTS: long inputs at a high sampling
-- temperature can skip, repeat or babble ("nói lung tung"), most visibly on the
-- long greeting that was synthesised as ONE pass (<= 800 chars).
-- Only rows still at the shipped defaults move; administrator choices are kept.
UPDATE platform_settings
SET value = '0.70'
WHERE key = 'tts.vieneu.temperature'
  AND value = '0.82';

-- Longer texts are synthesised sentence by sentence (min 6 words per piece);
-- short bridging lines (<= 220 chars) still go in one pass with no seams.
UPDATE platform_settings
SET value = '220'
WHERE key = 'tts.vieneu.short_utterance_chars'
  AND value = '800';
