import { describe, expect, it } from 'vitest';
import {
  answerForLanguage,
  isUsableExpectedAnswer,
  pickExpectedAnswer,
} from '@/lib/expected-answer';

describe('expected-answer', () => {
  it('rejects empty and crawler junk', () => {
    expect(isUsableExpectedAnswer('')).toBe(false);
    expect(isUsableExpectedAnswer('$81')).toBe(false);
    expect(isUsableExpectedAnswer('$7a')).toBe(false);
  });

  it('picks first usable candidate', () => {
    expect(pickExpectedAnswer('$81', 'Real answer')).toBe('Real answer');
  });

  it('prefers language then fallback', () => {
    expect(answerForLanguage('vi', 'EN', 'VI')).toBe('VI');
    expect(answerForLanguage('en', '$81', 'VI')).toBe('VI');
  });
});
