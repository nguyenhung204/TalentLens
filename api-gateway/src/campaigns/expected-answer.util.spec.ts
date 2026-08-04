import {
  answerForLanguage,
  isUsableExpectedAnswer,
  pickExpectedAnswer,
} from './expected-answer.util';

describe('expected-answer util', () => {
  it('rejects empty and crawler junk', () => {
    expect(isUsableExpectedAnswer('')).toBe(false);
    expect(isUsableExpectedAnswer('  ')).toBe(false);
    expect(isUsableExpectedAnswer(null)).toBe(false);
    expect(isUsableExpectedAnswer('$81')).toBe(false);
    expect(isUsableExpectedAnswer('$7a')).toBe(false);
  });

  it('accepts real answers', () => {
    expect(isUsableExpectedAnswer('Use consistent error envelopes')).toBe(
      true,
    );
  });

  it('picks first usable candidate', () => {
    expect(pickExpectedAnswer('$81', '', 'Real answer')).toBe('Real answer');
  });

  it('prefers language-specific then fallback', () => {
    expect(answerForLanguage('vi', 'EN ans', 'VI ans')).toBe('VI ans');
    expect(answerForLanguage('vi', 'EN ans', null)).toBe('EN ans');
    expect(answerForLanguage('en', 'EN ans', 'VI ans')).toBe('EN ans');
    expect(answerForLanguage('en', '$81', 'VI ans')).toBe('VI ans');
  });
});
