import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { FakeRedis } from './__tests__/fake-redis';
import { RefreshTokenStore } from './refresh-token.store';

const DAY_SECONDS = 86_400;
const REUSE_GRACE_MS = 10_000;

function makeConfig(overrides: Record<string, unknown> = {}): ConfigService {
  return {
    get: <T>(key: string, fallback?: T) =>
      (key in overrides ? overrides[key] : fallback) as T,
  } as unknown as ConfigService;
}

function keyFor(token: string): string {
  return `refresh_token:${crypto
    .createHash('sha256')
    .update(token)
    .digest('hex')}`;
}

function consumedKeyFor(token: string): string {
  return `refresh_token_consumed:${crypto
    .createHash('sha256')
    .update(token)
    .digest('hex')}`;
}

describe('RefreshTokenStore', () => {
  let redis: FakeRedis;
  let store: RefreshTokenStore;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    redis = new FakeRedis();
    store = new RefreshTokenStore(redis.asRedis(), makeConfig());
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('issue', () => {
    it('returns a 128-char hex token (64 random bytes)', async () => {
      const token = await store.issue('user-1');

      expect(token).toMatch(/^[0-9a-f]{128}$/);
    });

    it('never returns the same token twice', async () => {
      const tokens = await Promise.all(
        Array.from({ length: 50 }, () => store.issue('user-1')),
      );

      expect(new Set(tokens).size).toBe(50);
    });

    it('stores the token hashed, never in plaintext', async () => {
      const token = await store.issue('user-1');

      expect(redis.keys()).toEqual([keyFor(token)]);
      expect(redis.keys()[0]).not.toContain(token);
      expect(redis.peek(keyFor(token))).toBe('user-1');
    });

    it('applies the configured TTL in seconds', async () => {
      await store.issue('user-1');

      expect(redis.calls[0].args[2]).toBe('EX');
      expect(redis.calls[0].args[3]).toBe(7 * DAY_SECONDS);
    });

    it('honours JWT_REFRESH_EXPIRY_DAYS', async () => {
      const custom = new RefreshTokenStore(
        redis.asRedis(),
        makeConfig({ JWT_REFRESH_EXPIRY_DAYS: 30 }),
      );

      expect(custom.ttl).toBe(30 * DAY_SECONDS);
      await custom.issue('user-1');
      expect(redis.calls[0].args[3]).toBe(30 * DAY_SECONDS);
    });

    it.each([0, -5, NaN, 'abc'])(
      'falls back to 7 days for invalid config value %p',
      (value) => {
        const custom = new RefreshTokenStore(
          redis.asRedis(),
          makeConfig({ JWT_REFRESH_EXPIRY_DAYS: value }),
        );

        expect(custom.ttl).toBe(7 * DAY_SECONDS);
      },
    );
  });

  describe('consume', () => {
    it('returns the owning userId', async () => {
      const token = await store.issue('user-42');

      await expect(store.consume(token)).resolves.toBe('user-42');
    });

    it('is single-use: a second redemption fails', async () => {
      const token = await store.issue('user-1');

      await expect(store.consume(token)).resolves.toBe('user-1');
      await expect(store.consume(token)).resolves.toBeNull();
    });

    it('deletes the live key on redemption, leaving only a hashed tombstone', async () => {
      const token = await store.issue('user-1');

      await store.consume(token);

      expect(redis.peek(keyFor(token))).toBeNull();
      expect(redis.keys()).toEqual([consumedKeyFor(token)]);
      expect(redis.keys()[0]).not.toContain(token);
    });

    it('redeems atomically via GETDEL (no read-then-delete race)', async () => {
      const token = await store.issue('user-1');
      redis.calls.length = 0;

      await store.consume(token);

      expect(redis.calls.map((c) => c.command)).toEqual([
        'getdel',
        'srem',
        'set',
      ]);
    });

    it('tombstones a redeemed token for the full refresh lifetime', async () => {
      const token = await store.issue('user-1');

      await store.consume(token);

      const tombstone = redis.calls.find(
        (c) => c.command === 'set' && c.args[0] === consumedKeyFor(token),
      );
      expect(tombstone?.args).toEqual([
        consumedKeyFor(token),
        `user-1|${Date.now()}`,
        'EX',
        7 * DAY_SECONDS,
      ]);
    });

    it('revokes every session of the user when a rotated token is replayed', async () => {
      const stolen = await store.issue('user-1');
      const otherDevice = await store.issue('user-1');
      const rotated = await store.issue('user-1');
      await store.consume(stolen);
      jest.advanceTimersByTime(REUSE_GRACE_MS + 1);

      await expect(store.consume(stolen)).resolves.toBeNull();

      await expect(store.consume(otherDevice)).resolves.toBeNull();
      await expect(store.consume(rotated)).resolves.toBeNull();
    });

    it('refuses but does not revoke when a token is replayed within the concurrent-refresh grace window', async () => {
      const raced = await store.issue('user-1');
      const otherTab = await store.issue('user-1');
      await store.consume(raced);
      jest.advanceTimersByTime(REUSE_GRACE_MS - 1);

      await expect(store.consume(raced)).resolves.toBeNull();

      await expect(store.consume(otherTab)).resolves.toBe('user-1');
    });

    it('does not touch other users when a token is replayed', async () => {
      const stolen = await store.issue('user-1');
      const bystander = await store.issue('user-2');
      await store.consume(stolen);

      await store.consume(stolen);

      await expect(store.consume(bystander)).resolves.toBe('user-2');
    });

    it('treats an unknown token as plain invalid without revoking anything', async () => {
      const live = await store.issue('user-1');
      redis.calls.length = 0;

      await expect(store.consume('f'.repeat(128))).resolves.toBeNull();

      expect(redis.calls.map((c) => c.command)).not.toContain('smembers');
      await expect(store.consume(live)).resolves.toBe('user-1');
    });

    it('forgets the tombstone once the refresh lifetime has passed', async () => {
      const stolen = await store.issue('user-1');
      await store.consume(stolen);
      jest.advanceTimersByTime(7 * DAY_SECONDS * 1000 + 1000);
      const fresh = await store.issue('user-1');

      await store.consume(stolen);

      await expect(store.consume(fresh)).resolves.toBe('user-1');
    });

    it('lets only one of many concurrent redemptions win', async () => {
      const token = await store.issue('user-1');

      const results = await Promise.all(
        Array.from({ length: 10 }, () => store.consume(token)),
      );

      expect(results.filter((r) => r === 'user-1')).toHaveLength(1);
      expect(results.filter((r) => r === null)).toHaveLength(9);
    });

    it('rejects an unknown token', async () => {
      await expect(store.consume('not-a-real-token')).resolves.toBeNull();
    });

    it.each(['', null, undefined])('rejects empty token %p', async (value) => {
      await expect(
        store.consume(value as unknown as string),
      ).resolves.toBeNull();
    });

    it('rejects a token past its TTL', async () => {
      const token = await store.issue('user-1');

      jest.advanceTimersByTime(7 * DAY_SECONDS * 1000 + 1);

      await expect(store.consume(token)).resolves.toBeNull();
    });

    it('still accepts a token one second before expiry', async () => {
      const token = await store.issue('user-1');

      jest.advanceTimersByTime(7 * DAY_SECONDS * 1000 - 1000);

      await expect(store.consume(token)).resolves.toBe('user-1');
    });

    it('does not leak one user token into another user session', async () => {
      const tokenA = await store.issue('user-a');
      const tokenB = await store.issue('user-b');

      await expect(store.consume(tokenA)).resolves.toBe('user-a');
      await expect(store.consume(tokenB)).resolves.toBe('user-b');
    });
  });

  describe('revoke', () => {
    it('makes the token unusable', async () => {
      const token = await store.issue('user-1');

      await store.revoke(token);

      await expect(store.consume(token)).resolves.toBeNull();
    });

    it('is idempotent for unknown tokens', async () => {
      await expect(store.revoke('nope')).resolves.toBeUndefined();
      await expect(store.revoke('nope')).resolves.toBeUndefined();
    });

    it.each(['', null, undefined])(
      'skips Redis entirely for empty token %p',
      async (value) => {
        await store.revoke(value as unknown as string);

        expect(redis.calls).toHaveLength(0);
      },
    );

    it('leaves the other sessions of the same user alone', async () => {
      const phone = await store.issue('user-1');
      const laptop = await store.issue('user-1');

      await store.revoke(phone);

      await expect(store.consume(laptop)).resolves.toBe('user-1');
    });
  });

  it('keeps no redeemable token in Redis once every token is consumed or revoked', async () => {
    const consumed = await store.issue('user-1');
    const revoked = await store.issue('user-1');

    await store.consume(consumed);
    await store.revoke(revoked);

    // Only the reuse-detection tombstone of the consumed token survives.
    expect(redis.keys()).toEqual([consumedKeyFor(consumed)]);
  });
});
