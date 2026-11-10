import { Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import type { JwtPayload } from '../../src/auth/interfaces';
import {
  REVOKED_AT_KEY_PREFIX,
  TokenRevocationService,
} from '../../src/auth/token-revocation.service';
import { createRedisTestClient, redisTimeMs } from './redis-setup';

/**
 * `releaseLockSkew` and the lock marker on a REAL Redis (job 006, AC1.6):
 * the Lua script reads `TIME` itself and must write a plain 13-digit integer.
 * No Redis → `beforeAll` rejects and every test here fails (never skipped).
 */
const USER = '33333333-3333-4333-8333-333333333333';
const KEY = `${REVOKED_AT_KEY_PREFIX}${USER}`;
const MARKER_TTL = 2 * 60 * 60 + 60;

describe('TokenRevocationService on real Redis', () => {
  let redis: Redis;
  let service: TokenRevocationService;

  const token = (iatMs: number): JwtPayload => ({
    sub: USER,
    email: 'r@corp.vn',
    roles: ['candidate'],
    iat_ms: iatMs,
  });

  beforeAll(async () => {
    redis = await createRedisTestClient();
    service = new TokenRevocationService(
      redis,
      { accessTtlSeconds: 900 } as never,
      { revokeAll: jest.fn().mockResolvedValue(undefined) } as never,
    );
  });
  afterAll(() => redis?.disconnect());

  beforeEach(async () => {
    await redis.flushdb();
    // A Lua error must fail the test, not be swallowed into a warning.
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((message) => {
      throw new Error(`unexpected warning: ${String(message)}`);
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('the marker TTL matches the 2 h scoped token + 60 s', () => {
    expect(service.markerTtlSeconds).toBe(MARKER_TTL);
  });

  it('(i) lowers a future marker to Redis now, as 13 digits, keeping EX', async () => {
    const before = await redisTimeMs(redis);
    await redis.set(KEY, String(before + 5_000), 'EX', MARKER_TTL);

    await service.releaseLockSkew(USER);

    const after = await redisTimeMs(redis);
    const raw = await redis.get(KEY);
    expect(raw).toMatch(/^\d{13}$/);
    expect(Number(raw)).toBeGreaterThanOrEqual(before);
    expect(Number(raw)).toBeLessThanOrEqual(after);
    const ttl = await redis.ttl(KEY);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(MARKER_TTL);
  });

  it('(ii) never raises a marker that is already in the past', async () => {
    const past = String((await redisTimeMs(redis)) - 60_000);
    await redis.set(KEY, past, 'EX', 120);

    await service.releaseLockSkew(USER);

    expect(await redis.get(KEY)).toBe(past);
    expect(await redis.ttl(KEY)).toBeLessThanOrEqual(120);
  });

  it('(iii) creates nothing when there is no marker', async () => {
    await service.releaseLockSkew(USER);
    expect(await redis.exists(KEY)).toBe(0);
  });

  it('(iv) lock then unlock: pre-lock tokens stay revoked, a later login passes', async () => {
    const lockTime = await redisTimeMs(redis);
    await expect(service.revoke(USER, { lock: true })).resolves.toBe('done');
    await expect(service.isRevoked(token(lockTime - 1_000))).resolves.toBe(
      true,
    );

    await service.releaseLockSkew(USER);

    const marker = Number(await redis.get(KEY));
    expect(marker).toBeLessThanOrEqual(await redisTimeMs(redis));
    await expect(service.isRevoked(token(lockTime - 1_000))).resolves.toBe(
      true,
    );
    await expect(service.isRevoked(token(marker + 1))).resolves.toBe(false);
  });
});
