import { Logger, UnauthorizedException } from '@nestjs/common';
import type { JwtPayload } from './interfaces';
import { JwtStrategy } from './strategies/jwt.strategy';
import {
  issuedAtMs,
  LOCK_SKEW_MS,
  REVOKED_AT_KEY_PREFIX,
  TokenRevocationService,
} from './token-revocation.service';

const USER = '11111111-1111-4111-8111-111111111111';
/** Redis TIME of the fake: 1_800_000_000 s + 250_000 µs. */
const REDIS_NOW_MS = 1_800_000_000_250;

function setup() {
  const store = new Map<string, string>();
  const redis = {
    get: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    set: jest.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    time: jest.fn(() => Promise.resolve(['1800000000', '250000'])),
  };
  const jwt = { accessTtlSeconds: 900 };
  const refreshTokens = { revokeAll: jest.fn().mockResolvedValue(undefined) };
  const service = new TokenRevocationService(
    redis as never,
    jwt as never,
    refreshTokens as never,
  );
  const waits: number[] = [];
  jest
    .spyOn(
      service as unknown as { wait: (ms: number) => Promise<void> },
      'wait',
    )
    .mockImplementation((ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    });
  return { service, redis, refreshTokens, store, waits };
}

const token = (extra: Partial<JwtPayload>): JwtPayload => ({
  sub: USER,
  email: 'u@corp.vn',
  roles: ['recruiter'],
  ...extra,
});

describe('TokenRevocationService', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('revoke', () => {
    it('lock: drops refresh tokens and stores Redis TIME + 5 s for one access TTL', async () => {
      const { service, redis, refreshTokens, store } = setup();
      await expect(service.revoke(USER, { lock: true })).resolves.toBe('done');
      expect(refreshTokens.revokeAll).toHaveBeenCalledWith(USER);
      expect(store.get(`${REVOKED_AT_KEY_PREFIX}${USER}`)).toBe(
        String(REDIS_NOW_MS + LOCK_SKEW_MS),
      );
      expect(redis.set).toHaveBeenCalledWith(
        `${REVOKED_AT_KEY_PREFIX}${USER}`,
        expect.any(String),
        'EX',
        960,
      );
    });

    it('role change: keeps refresh tokens and stores Redis TIME without margin', async () => {
      const { service, refreshTokens, store } = setup();
      await expect(service.revoke(USER, { lock: false })).resolves.toBe('done');
      expect(refreshTokens.revokeAll).not.toHaveBeenCalled();
      expect(store.get(`${REVOKED_AT_KEY_PREFIX}${USER}`)).toBe(
        String(REDIS_NOW_MS),
      );
    });

    it('retries a failing write 3 times (100/300/900 ms) then reports deferred (AC4.3)', async () => {
      const { service, redis, waits } = setup();
      redis.set.mockRejectedValue(new Error('READONLY'));
      await expect(service.revoke(USER, { lock: true })).resolves.toBe(
        'deferred',
      );
      expect(redis.set).toHaveBeenCalledTimes(4);
      expect(waits).toEqual([100, 300, 900]);
    });

    it('succeeds on a retry after a transient failure', async () => {
      const { service, redis } = setup();
      redis.time.mockRejectedValueOnce(new Error('ECONNRESET'));
      await expect(service.revoke(USER, { lock: false })).resolves.toBe('done');
    });
  });

  describe('isRevoked (AC4.2)', () => {
    async function revokedAtRoleChange() {
      const ctx = setup();
      await ctx.service.revoke(USER, { lock: false });
      return ctx;
    }

    it('lets a token signed 1 ms after revoked_at through', async () => {
      const { service } = await revokedAtRoleChange();
      await expect(
        service.isRevoked(token({ iat_ms: REDIS_NOW_MS + 1 })),
      ).resolves.toBe(false);
    });

    it('rejects a token signed at or before revoked_at', async () => {
      const { service } = await revokedAtRoleChange();
      await expect(
        service.isRevoked(token({ iat_ms: REDIS_NOW_MS })),
      ).resolves.toBe(true);
      await expect(
        service.isRevoked(token({ iat_ms: REDIS_NOW_MS - 60_000 })),
      ).resolves.toBe(true);
    });

    it('falls back to iat seconds for tokens without iat_ms', async () => {
      const { service } = await revokedAtRoleChange();
      await expect(
        service.isRevoked(token({ iat: 1_800_000_000 })),
      ).resolves.toBe(true);
      expect(issuedAtMs(token({ iat: 5 }))).toBe(5000);
    });

    it('passes users that were never revoked', async () => {
      const { service } = setup();
      await expect(service.isRevoked(token({ iat_ms: 1 }))).resolves.toBe(
        false,
      );
    });

    it('fails open on a Redis read error and warns at most once a minute (AC4.3)', async () => {
      const { service, redis } = setup();
      redis.get.mockRejectedValue(new Error('Connection is closed'));
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      await expect(service.isRevoked(token({ iat_ms: 1 }))).resolves.toBe(
        false,
      );
      await expect(service.isRevoked(token({ iat_ms: 1 }))).resolves.toBe(
        false,
      );
      expect(warn).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1_000_000 + 60_000);
      await service.isRevoked(token({ iat_ms: 1 }));
      expect(warn).toHaveBeenCalledTimes(2);
    });
  });
});

describe('JwtStrategy.validate', () => {
  const strategy = (revoked: boolean) =>
    new JwtStrategy(
      { getPublicKey: () => 'unused-public-key' } as never,
      { isRevoked: jest.fn().mockResolvedValue(revoked) } as never,
    );

  it('returns the payload of a live token', async () => {
    const payload = token({ iat_ms: 1 });
    await expect(strategy(false).validate(payload)).resolves.toBe(payload);
  });

  it('answers 401 for a revoked token (AC4.1)', async () => {
    await expect(strategy(true).validate(token({}))).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
