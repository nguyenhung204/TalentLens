import {
  decideFailure,
  MAX_RETRY_COUNT,
  MAX_RETRY_DELAY_MS,
  resolveLeaseSeconds,
  sortByClaimOrder,
} from './outbox-retry-policy';

describe('outbox retry policy', () => {
  it('backs off exponentially below the retry cap', () => {
    expect(decideFailure('x.y', 0)).toEqual({
      kind: 'retry',
      retryCount: 1,
      delayMs: 2000,
    });
    expect(decideFailure('x.y', 2)).toEqual({
      kind: 'retry',
      retryCount: 3,
      delayMs: 8000,
    });
  });

  it('dead-letters ordinary events once retries are exhausted', () => {
    expect(decideFailure('x.y', MAX_RETRY_COUNT - 1)).toEqual({
      kind: 'dead_letter',
      retryCount: MAX_RETRY_COUNT,
    });
  });

  it('never fails session.created: retains it at the capped count and max delay', () => {
    expect(decideFailure('session.created', MAX_RETRY_COUNT - 1)).toEqual({
      kind: 'retain',
      retryCount: MAX_RETRY_COUNT - 1,
      delayMs: MAX_RETRY_DELAY_MS,
    });
    expect(decideFailure('session.created', 2).kind).toBe('retry');
  });

  it('keeps the lease longer than batch publish plus fallback', () => {
    expect(resolveLeaseSeconds(0, 10_000)).toBe(120);
    expect(resolveLeaseSeconds(5, 10_000)).toBe(30);
    expect(resolveLeaseSeconds(300, 10_000)).toBe(300);
  });

  it('restores claim order by due time then creation time', () => {
    const rows = [
      { id: 'c', due_at: '2026-01-01T00:00:02Z', created_at: '2026-01-01' },
      { id: 'b', due_at: '2026-01-01T00:00:01Z', created_at: '2026-01-02' },
      { id: 'a', due_at: '2026-01-01T00:00:01Z', created_at: '2026-01-01' },
    ];
    expect(sortByClaimOrder(rows).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });
});
