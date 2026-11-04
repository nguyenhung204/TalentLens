import {
  canResend,
  needsLegacyRerender,
  resendIdempotencyKey,
} from './resend-policy';

describe('resend-policy', () => {
  it('only bounced or failed deliveries can be resent', () => {
    expect(canResend('BOUNCED')).toBe(true);
    expect(canResend('FAILED')).toBe(true);
    for (const s of [
      'QUEUED',
      'PROCESSING',
      'SENT',
      'DELIVERED',
      'COMPLAINED',
      'RETRY_WAIT',
    ])
      expect(canResend(s)).toBe(false);
  });

  it('legacy shells (unresolved content_body) need a re-render; null html does not', () => {
    expect(needsLegacyRerender('<html>{{content_body}}</html>')).toBe(true);
    expect(needsLegacyRerender('<p>final</p>')).toBe(false);
    expect(needsLegacyRerender(null)).toBe(false);
  });

  it('resend idempotency key suffixes the original with the timestamp', () => {
    expect(resendIdempotencyKey('key', 123)).toBe('key:resend:123');
  });
});
