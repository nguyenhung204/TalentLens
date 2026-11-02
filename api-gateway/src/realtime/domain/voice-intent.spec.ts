import { readFileSync } from 'fs';
import { join } from 'path';
import { matchVoiceIntent } from './voice-intent';
import { evaluateTranscriptFinal } from '../transcript-final-gate';

interface VoiceIntentCase {
  text: string;
  intent: string;
  residual: string;
}

// Shared with workflow-service (authority) and the frontend copy.
const VECTORS = join(
  __dirname,
  '../../../../workflow-service/internal/workflow/testdata/voice_intent_cases.json',
);

const cases = (
  JSON.parse(readFileSync(VECTORS, 'utf8')) as { cases: VoiceIntentCase[] }
).cases;

describe('matchVoiceIntent (shared vectors)', () => {
  it('loads the shared vector set', () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
  });

  it.each(cases.map((c) => [c.text, c] as const))('%s', (_text, c) => {
    expect(matchVoiceIntent(c.text)).toEqual({
      intent: c.intent,
      residual: c.residual,
    });
  });
});

describe('evaluateTranscriptFinal + voice intent', () => {
  it('flushes a short spoken repeat request at once instead of coalescing', () => {
    const buffer = new Map<string, string>();
    const result = evaluateTranscriptFinal('s1', 'Nhắc lại câu hỏi', buffer);
    expect(result).toEqual({
      shouldSubmit: true,
      cleanText: 'Nhắc lại câu hỏi',
    });
    expect(buffer.has('s1')).toBe(false);
  });

  it('flushes a short hold request and includes earlier coalesced words', () => {
    const buffer = new Map<string, string>([['s1', 'Ừm,']]);
    const result = evaluateTranscriptFinal('s1', 'cho tôi vài giây', buffer);
    expect(result.shouldSubmit).toBe(true);
    expect(result.cleanText).toBe('Ừm, cho tôi vài giây');
  });

  it('still coalesces an ordinary short final', () => {
    const buffer = new Map<string, string>();
    const result = evaluateTranscriptFinal('s1', 'tôi dùng Redis', buffer);
    expect(result.shouldSubmit).toBe(false);
    expect(buffer.get('s1')).toBe('tôi dùng Redis');
  });
});
