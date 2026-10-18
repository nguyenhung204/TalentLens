import {
  REDACTED,
  isSensitiveKey,
  redactPayload,
  redactPii,
  redactString,
} from './pii-redaction';

describe('pii-redaction', () => {
  it('hides values of sensitive keys wholesale, at any depth', () => {
    const out = redactPii({
      sessionId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427',
      candidate: { email: 'a@b.co', phone: '0901234567', full_name: 'An' },
      inviteToken: 'abc',
      headers: { Authorization: 'Bearer xyz', 'x-dlq-reason': 'boom' },
      list: [{ password: 'p' }],
    });
    expect(out).toEqual({
      sessionId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427',
      candidate: { email: REDACTED, phone: REDACTED, full_name: 'An' },
      inviteToken: REDACTED,
      headers: { Authorization: REDACTED, 'x-dlq-reason': 'boom' },
      list: [{ password: REDACTED }],
    });
  });

  it('masks e-mails, phones, JWTs and bearer tokens inside free text', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const text = `send to an.nguyen@example.com / +84 901 234 567 failed, token ${jwt}, auth Bearer abcdefghijk123`;
    const out = redactString(text);
    expect(out).not.toContain('example.com');
    expect(out).not.toContain('901 234 567');
    expect(out).not.toContain(jwt);
    expect(out).not.toContain('abcdefghijk123');
    expect(out).toContain('Bearer [redacted]');
  });

  it('keeps UUIDs, timestamps, offsets and scores readable', () => {
    const value = {
      id: '1b4e28ba-2fa1-11d2-883f-0016d3cca427',
      at: '2026-10-18T09:15:00.000Z',
      offset: '1234567',
      score: 7.5,
      ok: true,
    };
    expect(redactPii(value)).toEqual(value);
  });

  it('decodes JSON-string payloads before redacting', () => {
    const out = redactPayload(
      JSON.stringify({ sessionId: 's1', candidateEmail: 'x@y.vn' }),
    );
    expect(out).toEqual({ sessionId: 's1', candidateEmail: REDACTED });
    expect(redactPayload('plain x@y.vn')).toBe(`plain ${REDACTED}`);
  });

  it('does not mutate its input', () => {
    const input = { email: 'a@b.co' };
    redactPii(input);
    expect(input.email).toBe('a@b.co');
  });

  it('classifies keys', () => {
    expect(isSensitiveKey('refresh_token')).toBe(true);
    expect(isSensitiveKey('candidate_email')).toBe(true);
    expect(isSensitiveKey('sessionId')).toBe(false);
    expect(isSensitiveKey('topic')).toBe(false);
  });
});
