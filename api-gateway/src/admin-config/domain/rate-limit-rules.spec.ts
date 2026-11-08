import {
  applyRateLimitPatch,
  isCatchAll,
  sameRateLimit,
} from './rate-limit-rules';

const CURRENT = { maxRequests: 600, windowSeconds: 60, exempt: false };

describe('applyRateLimitPatch (job 005 D11)', () => {
  it('rejects a catch-all slower than 1 request per second (AC6.1)', () => {
    expect(
      applyRateLimitPatch('/*', CURRENT, {
        maxRequests: 30,
        windowSeconds: 60,
      }),
    ).toMatchObject({ ok: false });
  });

  it('accepts exactly 1 request per second on the catch-all', () => {
    expect(
      applyRateLimitPatch('/*', CURRENT, {
        maxRequests: 60,
        windowSeconds: 60,
      }),
    ).toMatchObject({ ok: true });
  });

  it('never lets the catch-all be exempt', () => {
    expect(applyRateLimitPatch('/*', CURRENT, { exempt: true }).ok).toBe(false);
  });

  it.each([
    { maxRequests: 0 },
    { maxRequests: 100_001 },
    { maxRequests: 1.5 },
    { windowSeconds: 0 },
    { windowSeconds: 86_401 },
  ])('rejects out-of-bound values %o', (patch) => {
    expect(applyRateLimitPatch('/cv/upload-url', CURRENT, patch).ok).toBe(
      false,
    );
  });

  it('rejects an empty patch', () => {
    expect(applyRateLimitPatch('/cv/upload-url', CURRENT, {}).ok).toBe(false);
  });

  it('merges a partial patch and lets a specific row be exempt or slow', () => {
    expect(
      applyRateLimitPatch('/cv/upload-url', CURRENT, {
        maxRequests: 1,
        exempt: true,
      }),
    ).toEqual({
      ok: true,
      values: { maxRequests: 1, windowSeconds: 60, exempt: true },
    });
    expect(applyRateLimitPatch('/*', CURRENT, { maxRequests: 1200 })).toEqual({
      ok: true,
      values: { maxRequests: 1200, windowSeconds: 60, exempt: false },
    });
  });

  it('knows the catch-all and compares values', () => {
    expect(isCatchAll('/*')).toBe(true);
    expect(isCatchAll('/cv/*')).toBe(false);
    expect(sameRateLimit(CURRENT, { ...CURRENT })).toBe(true);
    expect(sameRateLimit(CURRENT, { ...CURRENT, exempt: true })).toBe(false);
  });
});
