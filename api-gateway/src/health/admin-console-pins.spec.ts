import { TokenRevocationService } from '../auth/token-revocation.service';
import { DependencyCheckerService } from './dependency-checker.service';

/**
 * Tester pins for job 005 (round 1): the builder's specs assert through the
 * exported constants, so changing a constant passes them. These pin the
 * literal values the spec promises (AC2.5: ≤ 2.5 s; lock margin 5 s).
 */
describe('spec literals', () => {
  afterEach(() => jest.useRealTimers());

  it('a hung probe is reported down at 2000 ms, not later (AC2.5)', async () => {
    jest.useFakeTimers();
    const checker = new DependencyCheckerService(
      { ping: jest.fn() } as never,
      { ping: jest.fn() } as never,
      { checkReady: jest.fn(() => new Promise(() => undefined)) } as never,
      { get: jest.fn() } as never,
    );
    let settled: unknown;
    void checker.checkOne('ai').then((r) => (settled = r));
    await jest.advanceTimersByTimeAsync(1999);
    expect(settled).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toEqual({
      status: 'down',
      error: 'timeout',
      latencyMs: 2000,
    });
  });

  it('lock stores Redis TIME + 5000 ms; a token signed 4.9 s after the lock is still rejected', async () => {
    const store = new Map<string, string>();
    const redis = {
      get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
      set: jest.fn((k: string, v: string) => {
        store.set(k, v);
        return Promise.resolve('OK');
      }),
      time: jest.fn(() => Promise.resolve(['1800000000', '0'])),
    };
    const service = new TokenRevocationService(
      redis as never,
      { accessTtlSeconds: 900 } as never,
      { revokeAll: jest.fn().mockResolvedValue(undefined) } as never,
    );
    await service.revoke('u1', { lock: true });
    expect(store.get('auth:revoked_at:u1')).toBe('1800000005000');
    const payload = { sub: 'u1', email: 'e', roles: [] };
    await expect(
      service.isRevoked({ ...payload, iat_ms: 1_800_000_004_900 }),
    ).resolves.toBe(true);
    await expect(
      service.isRevoked({ ...payload, iat_ms: 1_800_000_005_001 }),
    ).resolves.toBe(false);
  });
});
