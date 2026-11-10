import { createHash } from 'node:crypto';
import {
  audienceHash,
  decideBulkSend,
  decideBulkSendByHash,
  MAX_BULK_RECIPIENTS,
  parseAudienceScope,
} from './bulk-audience-rules';

describe('bulk-audience-rules', () => {
  it('cap is 500', () => {
    expect(MAX_BULK_RECIPIENTS).toBe(500);
  });

  it.each([
    [100, 100, { kind: 'send', skippedStale: 0 }],
    [0, 100, { kind: 'send', skippedStale: 100 }],
    [97, 100, { kind: 'send', skippedStale: 3 }],
    [101, 100, { kind: 'changed' }],
    [501, 500, { kind: 'too_many' }],
    [501, 600, { kind: 'too_many' }],
    [500, 500, { kind: 'send', skippedStale: 0 }],
  ])('resolved %d / expected %d -> %j', (resolved, expected, decision) => {
    expect(decideBulkSend(resolved, expected)).toEqual(decision);
  });

  it('over the cap wins over a changed audience', () => {
    expect(decideBulkSend(600, 100)).toEqual({ kind: 'too_many' });
  });

  it('scope defaults to not_mailed', () => {
    expect(parseAudienceScope(undefined)).toBe('not_mailed');
    expect(parseAudienceScope('bogus')).toBe('not_mailed');
    expect(parseAudienceScope('mailed')).toBe('mailed');
    expect(parseAudienceScope('all')).toBe('all');
  });

  describe('audienceHash (job 006, AC2.1)', () => {
    const A = 'AAAAAAAA-0000-4000-8000-000000000001';
    const B = 'bbbbbbbb-0000-4000-8000-000000000002';

    it('is a 64-char lowercase hex digest', () => {
      expect(audienceHash([A, B])).toMatch(/^[0-9a-f]{64}$/);
    });

    it('ignores order and case', () => {
      expect(audienceHash([A, B])).toBe(audienceHash([B, A.toLowerCase()]));
    });

    it('is sha256 of the sorted lowercase ids joined by a newline', () => {
      const expected = createHash('sha256')
        .update([A.toLowerCase(), B].sort().join('\n'))
        .digest('hex');
      expect(audienceHash([B, A])).toBe(expected);
    });

    it('an empty list has a fixed hash (sha256 of "")', () => {
      expect(audienceHash([])).toBe(
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      );
    });

    it('differs when one id is swapped for another', () => {
      expect(audienceHash([A, B])).not.toBe(audienceHash([A, `${B}x`]));
    });
  });

  describe('decideBulkSendByHash (job 006, AC2.3)', () => {
    const ids = ['i-1', 'i-2', 'i-3'];
    const hash = audienceHash(ids);

    it('same set and count -> send, nothing stale', () => {
      expect(decideBulkSendByHash([...ids].reverse(), 3, hash)).toEqual({
        kind: 'send',
        skippedStale: 0,
      });
    });

    it('same count, different set -> changed', () => {
      expect(decideBulkSendByHash(['i-1', 'i-2', 'i-9'], 3, hash)).toEqual({
        kind: 'changed',
      });
    });

    it('hash matches but expected_count differs -> changed', () => {
      expect(decideBulkSendByHash(ids, 4, hash)).toEqual({ kind: 'changed' });
    });

    it('one fewer recipient is changed too, never send-the-rest', () => {
      expect(decideBulkSendByHash(['i-1', 'i-2'], 3, hash)).toEqual({
        kind: 'changed',
      });
    });

    it('over the cap is too_many before any hash comparison', () => {
      const many = Array.from({ length: 501 }, (_, i) => `i-${i}`);
      expect(decideBulkSendByHash(many, 501, audienceHash(many))).toEqual({
        kind: 'too_many',
      });
    });

    it('an empty set never matches (expected_count >= 1)', () => {
      expect(decideBulkSendByHash([], 1, audienceHash([]))).toEqual({
        kind: 'changed',
      });
    });
  });
});
