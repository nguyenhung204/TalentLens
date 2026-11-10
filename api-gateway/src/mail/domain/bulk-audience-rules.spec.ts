import {
  decideBulkSend,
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
});
