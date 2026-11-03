import { maskEmail } from './email-mask';

describe('maskEmail (domain)', () => {
  it('keeps the first character and hides the rest of the local part', () => {
    expect(maskEmail('candidate@example.com')).toBe('c********@example.com');
  });

  it('always shows at least two stars for short local parts', () => {
    expect(maskEmail('a@x.io')).toBe('a**@x.io');
    expect(maskEmail('ab@x.io')).toBe('a**@x.io');
    expect(maskEmail('abc@x.io')).toBe('a**@x.io');
    expect(maskEmail('abcd@x.io')).toBe('a***@x.io');
  });
});
