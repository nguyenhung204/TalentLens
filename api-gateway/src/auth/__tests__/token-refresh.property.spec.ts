import * as crypto from 'crypto';
import * as fc from 'fast-check';
import { ConfigService } from '@nestjs/config';
import * as pg from 'pg';
import { AuthService } from '../auth.service';
import { JwtService } from '../jwt.service';
import { RefreshTokenStore } from '../refresh-token.store';
import { FakeRedis } from './fake-redis';

// Mock pg module at the top level so AuthService uses the mock Pool
jest.mock('pg', () => {
  const mockQuery = jest.fn();
  const mockEnd = jest.fn();
  return {
    Pool: jest.fn(() => ({
      query: mockQuery,
      end: mockEnd,
    })),
    __mockQuery: mockQuery,
    __mockEnd: mockEnd,
  };
});

/** Handle on the mocked pg module's shared query spy. */
const pgMock = pg as unknown as { __mockQuery: jest.Mock };

/**
 * Property 4: Token Refresh Validity
 *
 * For any refresh token request, a new access token SHALL be issued if and only
 * if the provided refresh token was issued by us, has not been redeemed before,
 * and has not passed its TTL. Anything else SHALL always be rejected.
 *
 * Since refresh tokens moved to Redis, these properties are checked against the
 * real RefreshTokenStore over an in-memory Redis rather than against a
 * re-implementation of the lookup logic.
 *
 * **Validates: Requirements 1.6**
 */

const DAY_SECONDS = 86_400;
const TTL_SECONDS = 7 * DAY_SECONDS;

/** Mirrors the store's key derivation, to assert tokens are never stored raw. */
function keyFor(token: string): string {
  return `refresh_token:${crypto
    .createHash('sha256')
    .update(token)
    .digest('hex')}`;
}

// A refresh token as the implementation produces them: 64 random bytes as hex.
const refreshTokenArb = fc
  .uint8Array({ minLength: 64, maxLength: 64 })
  .map((bytes) => Buffer.from(bytes).toString('hex'));

// Arbitrary strings an attacker might present as a refresh token.
const arbitraryTokenStringArb = fc.oneof(
  refreshTokenArb,
  fc.string({ minLength: 1, maxLength: 256 }),
  fc.stringMatching(/^[0-9a-f]{1,128}$/),
);

const userIdArb = fc.uuid();

describe('Property 4: Token Refresh Validity', () => {
  let redis: FakeRedis;
  let store: RefreshTokenStore;
  let configService: ConfigService;
  /** Redeemable tokens only — redeemed-token tombstones are excluded. */
  const liveTokenCount = () =>
    redis.keys().filter((key) => key.startsWith('refresh_token:')).length;

  beforeEach(() => {
    configService = new ConfigService({ JWT_REFRESH_EXPIRY_DAYS: 7 });
    redis = new FakeRedis();
    store = new RefreshTokenStore(redis.asRedis(), configService);
  });

  describe('Storage confidentiality', () => {
    it('an issued token is never stored in plaintext', async () => {
      await fc.assert(
        fc.asyncProperty(userIdArb, async (userId) => {
          redis.clear();
          const token = await store.issue(userId);

          expect(redis.keys()).toEqual([keyFor(token)]);
          expect(redis.peek(keyFor(token))).toBe(userId);
          expect(JSON.stringify(redis.keys())).not.toContain(token);
        }),
        { numRuns: 200 },
      );
    });

    it('the key derivation is deterministic for the same token', () => {
      fc.assert(
        fc.property(refreshTokenArb, (token) => {
          expect(keyFor(token)).toBe(keyFor(token));
        }),
        { numRuns: 200 },
      );
    });

    it('distinct tokens never collide on the same key', () => {
      fc.assert(
        fc.property(refreshTokenArb, refreshTokenArb, (a, b) => {
          fc.pre(a !== b);
          expect(keyFor(a)).not.toBe(keyFor(b));
        }),
        { numRuns: 200 },
      );
    });
  });

  describe('Store acceptance logic', () => {
    it('an issued, unredeemed, unexpired token SHALL be accepted', async () => {
      await fc.assert(
        fc.asyncProperty(userIdArb, async (userId) => {
          redis.clear();
          const token = await store.issue(userId);

          await expect(store.consume(token)).resolves.toBe(userId);
        }),
        { numRuns: 200 },
      );
    });

    it('a token that was never issued SHALL always be rejected', async () => {
      await fc.assert(
        fc.asyncProperty(
          arbitraryTokenStringArb,
          userIdArb,
          async (forged, userId) => {
            redis.clear();
            const genuine = await store.issue(userId);
            fc.pre(forged !== genuine);

            await expect(store.consume(forged)).resolves.toBeNull();
          },
        ),
        { numRuns: 300 },
      );
    });

    it('a token SHALL be redeemable at most once, however many attempts', async () => {
      await fc.assert(
        fc.asyncProperty(
          userIdArb,
          fc.integer({ min: 2, max: 12 }),
          async (userId, attempts) => {
            redis.clear();
            const token = await store.issue(userId);

            const results = await Promise.all(
              Array.from({ length: attempts }, () => store.consume(token)),
            );

            expect(results.filter((r) => r === userId)).toHaveLength(1);
            expect(results.filter((r) => r === null)).toHaveLength(
              attempts - 1,
            );
          },
        ),
        { numRuns: 100 },
      );
    });

    it('a revoked token SHALL always be rejected', async () => {
      await fc.assert(
        fc.asyncProperty(userIdArb, async (userId) => {
          redis.clear();
          const token = await store.issue(userId);

          await store.revoke(token);

          await expect(store.consume(token)).resolves.toBeNull();
        }),
        { numRuns: 200 },
      );
    });

    it('redemption SHALL return the issuing user, never another one', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.uniqueArray(userIdArb, { minLength: 2, maxLength: 8 }),
          async (userIds) => {
            redis.clear();
            const issued = await Promise.all(
              userIds.map(async (userId) => ({
                userId,
                token: await store.issue(userId),
              })),
            );

            for (const { userId, token } of issued) {
              await expect(store.consume(token)).resolves.toBe(userId);
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('TTL-based expiry', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('a token SHALL be accepted at any point before its TTL', async () => {
      await fc.assert(
        fc.asyncProperty(
          userIdArb,
          fc.integer({ min: 0, max: TTL_SECONDS - 1 }),
          async (userId, elapsedSeconds) => {
            redis.clear();
            jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
            const token = await store.issue(userId);

            jest.advanceTimersByTime(elapsedSeconds * 1000);

            await expect(store.consume(token)).resolves.toBe(userId);
          },
        ),
        { numRuns: 200 },
      );
    });

    it('a token SHALL always be rejected once its TTL has passed', async () => {
      await fc.assert(
        fc.asyncProperty(
          userIdArb,
          fc.integer({ min: 0, max: 365 * DAY_SECONDS }),
          async (userId, extraSeconds) => {
            redis.clear();
            jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
            const token = await store.issue(userId);

            jest.advanceTimersByTime((TTL_SECONDS + extraSeconds) * 1000);

            await expect(store.consume(token)).resolves.toBeNull();
          },
        ),
        { numRuns: 200 },
      );
    });

    it('acceptance is an IFF condition on issuance and TTL', async () => {
      await fc.assert(
        fc.asyncProperty(
          userIdArb,
          fc.integer({ min: 0, max: 30 * DAY_SECONDS }),
          fc.boolean(),
          async (userId, elapsedSeconds, presentGenuineToken) => {
            redis.clear();
            jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
            const genuine = await store.issue(userId);
            const presented = presentGenuineToken
              ? genuine
              : crypto.randomBytes(64).toString('hex');

            jest.advanceTimersByTime(elapsedSeconds * 1000);

            const wasIssued = presented === genuine;
            const withinTtl = elapsedSeconds < TTL_SECONDS;
            const expected = wasIssued && withinTtl ? userId : null;

            await expect(store.consume(presented)).resolves.toBe(expected);
          },
        ),
        { numRuns: 400 },
      );
    });

    it('the configured expiry window drives the TTL exactly', () => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 365 }), (days) => {
          const custom = new RefreshTokenStore(
            new FakeRedis().asRedis(),
            new ConfigService({ JWT_REFRESH_EXPIRY_DAYS: days }),
          );

          expect(custom.ttl).toBe(days * DAY_SECONDS);
        }),
        { numRuns: 100 },
      );
    });
  });

  describe('Integration with AuthService refresh logic', () => {
    let authService: AuthService;
    let jwtService: JwtService;
    let mockQuery: jest.Mock;

    beforeEach(() => {
      mockQuery = pgMock.__mockQuery;
      mockQuery.mockReset();

      jwtService = new JwtService(configService);
      authService = new AuthService(
        configService,
        jwtService,
        store,
        { query: mockQuery, getClient: jest.fn() } as any,
        {
          emailExists: jest.fn().mockResolvedValue(false),
          findByEmail: jest.fn().mockResolvedValue(null),
          findById: jest.fn().mockImplementation(async () => {
            const result = await mockQuery();
            return result?.rows?.[0] ?? null;
          }),
          createUser: jest.fn(),
          createProfile: jest.fn(),
          addRole: jest.fn(),
        } as any,
        { issue: jest.fn(), consume: jest.fn() } as any,
      );
    });

    it('valid, unredeemed refresh tokens produce usable access tokens', () => {
      return fc.assert(
        fc.asyncProperty(
          userIdArb,
          fc.emailAddress(),
          fc.uniqueArray(fc.constantFrom('candidate', 'recruiter', 'admin'), {
            minLength: 1,
            maxLength: 3,
          }),
          async (userId, email, roles) => {
            redis.clear();
            mockQuery.mockReset();
            const token = await store.issue(userId);
            mockQuery.mockResolvedValueOnce({
              rows: [{ id: userId, email, roles }],
            });

            const result = await authService.refreshAccessToken(token);

            expect(result.tokens.accessToken.split('.')).toHaveLength(3);
            expect(result.tokens.refreshToken).toMatch(/^[0-9a-f]{128}$/);
            expect(result.user).toEqual({ id: userId, email, roles });

            const payload = jwtService.verify(result.tokens.accessToken);
            expect(payload).not.toBeNull();
            expect(payload!.sub).toBe(userId);
            expect(payload!.email).toBe(email);
            expect(payload!.roles).toEqual(roles);
          },
        ),
        { numRuns: 50 },
      );
    });

    it('rotation invalidates the presented token every time', () => {
      return fc.assert(
        fc.asyncProperty(userIdArb, async (userId) => {
          redis.clear();
          mockQuery.mockReset();
          const token = await store.issue(userId);
          mockQuery.mockResolvedValue({
            rows: [{ id: userId, email: 'a@b.co', roles: ['candidate'] }],
          });

          const { tokens } = await authService.refreshAccessToken(token);

          expect(tokens.refreshToken).not.toBe(token);
          await expect(authService.refreshAccessToken(token)).rejects.toThrow(
            'Invalid or expired refresh token',
          );
          // An immediate replay falls inside the concurrent-refresh grace
          // window: refused, but the freshly rotated token survives. Replays
          // after the window revoke the family (refresh-token.store.spec.ts).
          expect(liveTokenCount()).toBe(1);
          expect(redis.peek(keyFor(tokens.refreshToken))).not.toBeNull();
        }),
        { numRuns: 50 },
      );
    });

    it('rotation leaves exactly the freshly rotated token live', () => {
      return fc.assert(
        fc.asyncProperty(userIdArb, async (userId) => {
          redis.clear();
          mockQuery.mockReset();
          const token = await store.issue(userId);
          mockQuery.mockResolvedValue({
            rows: [{ id: userId, email: 'a@b.co', roles: ['candidate'] }],
          });

          const { tokens } = await authService.refreshAccessToken(token);

          expect(liveTokenCount()).toBe(1);
          expect(redis.peek(keyFor(tokens.refreshToken))).toBe(userId);
        }),
        { numRuns: 50 },
      );
    });

    it('a chain of rotations keeps exactly one live token', () => {
      return fc.assert(
        fc.asyncProperty(
          userIdArb,
          fc.integer({ min: 1, max: 10 }),
          async (userId, rotations) => {
            redis.clear();
            mockQuery.mockReset();
            mockQuery.mockResolvedValue({
              rows: [{ id: userId, email: 'a@b.co', roles: ['candidate'] }],
            });

            let token = await store.issue(userId);
            const seen = new Set([token]);

            for (let i = 0; i < rotations; i += 1) {
              const { tokens } = await authService.refreshAccessToken(token);
              expect(seen.has(tokens.refreshToken)).toBe(false);
              seen.add(tokens.refreshToken);
              token = tokens.refreshToken;
              expect(liveTokenCount()).toBe(1);
            }
          },
        ),
        { numRuns: 30 },
      );
    });

    it('tokens that were never issued are always rejected', () => {
      return fc.assert(
        fc.asyncProperty(arbitraryTokenStringArb, async (token) => {
          redis.clear();
          mockQuery.mockReset();

          await expect(authService.refreshAccessToken(token)).rejects.toThrow(
            'Invalid or expired refresh token',
          );
          // Rejection happens in Redis, so PostgreSQL is never queried.
          expect(mockQuery).not.toHaveBeenCalled();
        }),
        { numRuns: 100 },
      );
    });

    it('expired refresh tokens are always rejected', () => {
      return fc.assert(
        fc.asyncProperty(
          userIdArb,
          fc.integer({ min: 1, max: 365 }),
          async (userId, extraDays) => {
            redis.clear();
            mockQuery.mockReset();
            jest.useFakeTimers();
            jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
            try {
              const token = await store.issue(userId);

              jest.advanceTimersByTime((TTL_SECONDS + extraDays) * 1000);

              await expect(
                authService.refreshAccessToken(token),
              ).rejects.toThrow('Invalid or expired refresh token');
            } finally {
              jest.useRealTimers();
            }
          },
        ),
        { numRuns: 100 },
      );
    });

    it('logout makes the token permanently unusable', () => {
      return fc.assert(
        fc.asyncProperty(userIdArb, async (userId) => {
          redis.clear();
          mockQuery.mockReset();
          const token = await store.issue(userId);

          await authService.logout(token);

          await expect(authService.refreshAccessToken(token)).rejects.toThrow(
            'Invalid or expired refresh token',
          );
          expect(redis.size).toBe(0);
        }),
        { numRuns: 100 },
      );
    });
  });
});
