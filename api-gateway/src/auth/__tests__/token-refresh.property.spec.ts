import * as crypto from 'crypto';
import * as fc from 'fast-check';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth.service';
import { JwtService } from '../jwt.service';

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

/**
 * Property 4: Token Refresh Validity
 *
 * For any refresh token request, a new access token SHALL be issued if and only if
 * the provided refresh token is both valid (matches stored hash) and unexpired.
 * Expired or invalid refresh tokens SHALL always be rejected.
 *
 * **Validates: Requirements 1.6**
 */

// Helper: replicate the hashing logic used in AuthService
function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// Helper: determine if a token should be accepted based on hash match + expiry
function shouldAcceptRefreshToken(
  providedToken: string,
  storedHash: string,
  expiresAt: Date,
  now: Date,
): boolean {
  const providedHash = hashToken(providedToken);
  const hashMatches = providedHash === storedHash;
  const isUnexpired = expiresAt > now;
  return hashMatches && isUnexpired;
}

// Custom Arbitrary: generate a valid refresh token (64-byte hex string, like the real implementation)
const refreshTokenArb = fc.uint8Array({ minLength: 64, maxLength: 64 }).map(
  (bytes) => Buffer.from(bytes).toString('hex'),
);

// Custom Arbitrary: generate arbitrary token strings (could be anything)
const arbitraryTokenStringArb = fc.oneof(
  refreshTokenArb,
  fc.string({ minLength: 1, maxLength: 256 }),
  fc.stringMatching(/^[0-9a-f]{1,128}$/),
);

// Custom Arbitrary: generate dates in a reasonable range around "now"
const dateAroundNowArb = fc.integer({ min: -365 * 24 * 3600, max: 365 * 24 * 3600 }).map(
  (offsetSeconds) => {
    const d = new Date();
    d.setSeconds(d.getSeconds() + offsetSeconds);
    return d;
  },
);

describe('Property 4: Token Refresh Validity', () => {
  describe('Token hashing determinism', () => {
    it('hashing the same token always produces the same hash', () => {
      fc.assert(
        fc.property(refreshTokenArb, (token) => {
          const hash1 = hashToken(token);
          const hash2 = hashToken(token);
          expect(hash1).toBe(hash2);
        }),
        { numRuns: 200 },
      );
    });

    it('different tokens produce different hashes (collision resistance)', () => {
      fc.assert(
        fc.property(refreshTokenArb, refreshTokenArb, (token1, token2) => {
          fc.pre(token1 !== token2);
          const hash1 = hashToken(token1);
          const hash2 = hashToken(token2);
          expect(hash1).not.toBe(hash2);
        }),
        { numRuns: 200 },
      );
    });
  });

  describe('Token acceptance logic', () => {
    it('a valid token with matching hash and unexpired date SHALL be accepted', () => {
      fc.assert(
        fc.property(
          refreshTokenArb,
          fc.integer({ min: 1, max: 365 * 24 * 3600 }),
          (token, futureOffsetSeconds) => {
            const storedHash = hashToken(token);
            const now = new Date();
            const expiresAt = new Date(now.getTime() + futureOffsetSeconds * 1000);

            const accepted = shouldAcceptRefreshToken(token, storedHash, expiresAt, now);
            expect(accepted).toBe(true);
          },
        ),
        { numRuns: 500 },
      );
    });

    it('a token with non-matching hash SHALL always be rejected regardless of expiry', () => {
      fc.assert(
        fc.property(
          refreshTokenArb,
          refreshTokenArb,
          dateAroundNowArb,
          (providedToken, differentToken, expiresAt) => {
            fc.pre(providedToken !== differentToken);
            const storedHash = hashToken(differentToken); // stored hash for a DIFFERENT token
            const now = new Date();

            const accepted = shouldAcceptRefreshToken(providedToken, storedHash, expiresAt, now);
            expect(accepted).toBe(false);
          },
        ),
        { numRuns: 500 },
      );
    });

    it('an expired token SHALL always be rejected even if hash matches', () => {
      fc.assert(
        fc.property(
          refreshTokenArb,
          fc.integer({ min: 1, max: 365 * 24 * 3600 }),
          (token, pastOffsetSeconds) => {
            const storedHash = hashToken(token);
            const now = new Date();
            // expiresAt is in the past (expired)
            const expiresAt = new Date(now.getTime() - pastOffsetSeconds * 1000);

            const accepted = shouldAcceptRefreshToken(token, storedHash, expiresAt, now);
            expect(accepted).toBe(false);
          },
        ),
        { numRuns: 500 },
      );
    });

    it('a token expiring exactly at "now" SHALL be rejected (strict inequality)', () => {
      fc.assert(
        fc.property(refreshTokenArb, (token) => {
          const storedHash = hashToken(token);
          const now = new Date();
          const expiresAt = new Date(now.getTime()); // expires exactly now

          const accepted = shouldAcceptRefreshToken(token, storedHash, expiresAt, now);
          expect(accepted).toBe(false);
        }),
        { numRuns: 200 },
      );
    });

    it('acceptance is an IFF condition: accepted iff hash matches AND unexpired', () => {
      fc.assert(
        fc.property(
          arbitraryTokenStringArb,
          refreshTokenArb,
          dateAroundNowArb,
          (providedToken, originalToken, expiresAt) => {
            const storedHash = hashToken(originalToken);
            const now = new Date();

            const providedHash = hashToken(providedToken);
            const hashMatches = providedHash === storedHash;
            const isUnexpired = expiresAt > now;
            const expectedAcceptance = hashMatches && isUnexpired;

            const actual = shouldAcceptRefreshToken(providedToken, storedHash, expiresAt, now);
            expect(actual).toBe(expectedAcceptance);
          },
        ),
        { numRuns: 1000 },
      );
    });
  });

  describe('Integration with AuthService refresh logic', () => {
    let authService: AuthService;
    let jwtService: JwtService;
    let mockQuery: jest.Mock;

    beforeEach(() => {
      const pg = require('pg');
      mockQuery = pg.__mockQuery;
      mockQuery.mockReset();

      const configService = new ConfigService({
        DB_HOST: 'localhost',
        DB_PORT: 5432,
        DB_NAME: 'interview_platform',
        DB_USER: 'postgres',
        DB_PASSWORD: 'postgres',
        JWT_REFRESH_EXPIRY_DAYS: 7,
      });

      jwtService = new JwtService(configService);
      authService = new AuthService(configService, jwtService);
    });

    it('valid + unexpired refresh tokens produce new access tokens', () => {
      return fc.assert(
        fc.asyncProperty(
          refreshTokenArb,
          fc.integer({ min: 1, max: 30 }),
          async (token, expiryDays) => {
            const expiresAt = new Date();
            expiresAt.setDate(expiresAt.getDate() + expiryDays);

            // Mock: token found in DB and unexpired
            mockQuery.mockReset();
            mockQuery.mockResolvedValueOnce({
              rows: [{
                id: 'token-id-1',
                user_id: 'user-id-1',
                expires_at: expiresAt.toISOString(),
              }],
            });
            // Mock: user exists
            mockQuery.mockResolvedValueOnce({
              rows: [{
                id: 'user-id-1',
                email: 'test@example.com',
                roles: ['candidate'],
              }],
            });
            // Mock: DELETE old token
            mockQuery.mockResolvedValueOnce({ rows: [] });
            // Mock: INSERT new token
            mockQuery.mockResolvedValueOnce({ rows: [] });

            const result = await authService.refreshAccessToken(token);

            expect(result.accessToken).toBeDefined();
            expect(result.accessToken.split('.')).toHaveLength(3);
            expect(result.refreshToken).toBeDefined();
            expect(result.refreshToken.length).toBeGreaterThan(0);

            // Verify the new access token is valid
            const payload = jwtService.verify(result.accessToken);
            expect(payload).not.toBeNull();
            expect(payload!.sub).toBe('user-id-1');
            expect(payload!.email).toBe('test@example.com');
            expect(payload!.roles).toEqual(['candidate']);
          },
        ),
        { numRuns: 50 },
      );
    });

    it('invalid refresh tokens (no hash match in DB) are always rejected', () => {
      return fc.assert(
        fc.asyncProperty(arbitraryTokenStringArb, async (token) => {
          // Mock: no token found in DB (hash doesn't match any stored hash)
          mockQuery.mockReset();
          mockQuery.mockResolvedValueOnce({ rows: [] });

          await expect(
            authService.refreshAccessToken(token),
          ).rejects.toThrow('Invalid refresh token');
        }),
        { numRuns: 100 },
      );
    });

    it('expired refresh tokens are always rejected even if hash matches', () => {
      return fc.assert(
        fc.asyncProperty(
          refreshTokenArb,
          fc.integer({ min: 1, max: 365 }),
          async (token, pastDays) => {
            const expiresAt = new Date();
            expiresAt.setDate(expiresAt.getDate() - pastDays); // expired

            // Mock: token found but expired
            mockQuery.mockReset();
            mockQuery.mockResolvedValueOnce({
              rows: [{
                id: 'token-id-1',
                user_id: 'user-id-1',
                expires_at: expiresAt.toISOString(),
              }],
            });
            // Mock: DELETE expired token
            mockQuery.mockResolvedValueOnce({ rows: [] });

            await expect(
              authService.refreshAccessToken(token),
            ).rejects.toThrow('Refresh token expired');
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
