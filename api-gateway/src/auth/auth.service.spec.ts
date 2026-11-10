import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as pg from 'pg';
import { AuthService } from './auth.service';
import { JwtService } from './jwt.service';
import { RefreshTokenStore } from './refresh-token.store';
import { FakeRedis } from './__tests__/fake-redis';

// Mock pg module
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

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';

describe('AuthService', () => {
  let authService: AuthService;
  let jwtService: JwtService;
  let configService: ConfigService;
  let refreshTokenStore: RefreshTokenStore;
  let redis: FakeRedis;
  /** Redeemable refresh tokens only — reuse-detection tombstones excluded. */
  const liveRefreshKeys = () =>
    redis.keys().filter((key) => key.startsWith('refresh_token:'));
  let mockQuery: jest.Mock;
  let userLookupQueue: Array<Record<string, unknown> | null>;

  /**
   * Queues the users-table row returned by the login/refresh lookup, twice:
   * once for the lookup, once for the post-signature re-read (B6).
   */
  function mockUserRow(overrides: Record<string, unknown> = {}) {
    const row = {
      id: USER_ID,
      email: 'test@example.com',
      roles: ['candidate'],
      ...overrides,
    };
    userLookupQueue.push(row, row);
  }

  beforeEach(() => {
    mockQuery = pgMock.__mockQuery;
    mockQuery.mockReset();
    userLookupQueue = [];

    configService = new ConfigService({
      DB_HOST: 'localhost',
      DB_PORT: 5432,
      DB_NAME: 'interview_platform',
      DB_USER: 'postgres',
      DB_PASSWORD: 'postgres',
      JWT_REFRESH_EXPIRY_DAYS: 7,
    });

    redis = new FakeRedis();
    jwtService = new JwtService(configService);
    refreshTokenStore = new RefreshTokenStore(redis.asRedis(), configService);

    const shiftUser = () => userLookupQueue.shift() ?? null;

    authService = new AuthService(
      configService,
      jwtService,
      refreshTokenStore,
      { execute: jest.fn() } as any,
      {
        emailExists: jest.fn().mockImplementation(async () => false),
        findByEmail: jest.fn().mockImplementation(async () => shiftUser()),
        findById: jest.fn().mockImplementation(async () => shiftUser()),
        createUser: jest.fn(),
        createProfile: jest.fn(),
        addRole: jest.fn(),
        linkCandidateByEmail: jest.fn().mockResolvedValue(undefined),
      } as any,
      {} as any,
      { issue: jest.fn(), consume: jest.fn() } as any,
    );
  });

  describe('login', () => {
    it('returns access and refresh tokens for valid credentials', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockUserRow({ password_hash: passwordHash });

      const result = await authService.login('test@example.com', 'password123');

      expect(result.tokens.accessToken.split('.')).toHaveLength(3);
      expect(result.tokens.refreshToken).toMatch(/^[0-9a-f]{128}$/);
    });

    it('returns the user projection without any secrets', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockUserRow({ password_hash: passwordHash });

      const { user } = await authService.login(
        'test@example.com',
        'password123',
      );

      expect(user).toEqual({
        id: USER_ID,
        email: 'test@example.com',
        roles: ['candidate'],
      });
      expect(user).not.toHaveProperty('password_hash');
    });

    it('stores the refresh token in Redis, not in PostgreSQL', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockUserRow({ password_hash: passwordHash });

      await authService.login('test@example.com', 'password123');

      expect(redis.size).toBe(1);
      expect(redis.keys()[0]).toMatch(/^refresh_token:[0-9a-f]{64}$/);
      // Login now uses UserRepository, so no raw db queries for auth lookup.
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException for a non-existent user', async () => {
      // userLookupQueue is empty, so findByEmail returns null

      await expect(
        authService.login('nonexistent@example.com', 'password123'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('issues no refresh token when credentials are rejected', async () => {
      // userLookupQueue is empty, so findByEmail returns null

      await expect(
        authService.login('nonexistent@example.com', 'password123'),
      ).rejects.toThrow(UnauthorizedException);
      expect(redis.size).toBe(0);
    });

    it('throws UnauthorizedException for a wrong password', async () => {
      const passwordHash = await bcrypt.hash('correctPassword', 10);
      mockUserRow({ password_hash: passwordHash });

      await expect(
        authService.login('test@example.com', 'wrongPassword'),
      ).rejects.toThrow(UnauthorizedException);
      expect(redis.size).toBe(0);
    });

    it('includes user roles in the access token', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockUserRow({
        email: 'admin@example.com',
        password_hash: passwordHash,
        roles: ['admin', 'recruiter'],
      });

      const result = await authService.login(
        'admin@example.com',
        'password123',
      );

      const payload = jwtService.verify(result.tokens.accessToken);
      expect(payload).not.toBeNull();
      expect(payload!.roles).toEqual(['admin', 'recruiter']);
      expect(payload!.sub).toBe(USER_ID);
      expect(payload!.email).toBe('admin@example.com');
    });

    it('gives concurrent logins independent refresh tokens', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockUserRow({ password_hash: passwordHash });
      mockUserRow({ password_hash: passwordHash });

      const [first, second] = await Promise.all([
        authService.login('test@example.com', 'password123'),
        authService.login('test@example.com', 'password123'),
      ]);

      expect(first.tokens.refreshToken).not.toBe(second.tokens.refreshToken);
      expect(redis.size).toBe(2);
    });
  });

  describe('refreshAccessToken', () => {
    it('issues a new pair for a valid refresh token', async () => {
      const refreshToken = await refreshTokenStore.issue(USER_ID);
      mockUserRow();

      const result = await authService.refreshAccessToken(refreshToken);

      expect(result.tokens.accessToken.split('.')).toHaveLength(3);
      expect(result.tokens.refreshToken).toMatch(/^[0-9a-f]{128}$/);
      expect(result.user.id).toBe(USER_ID);
    });

    it('rotates the token: the old one stops working', async () => {
      const oldToken = await refreshTokenStore.issue(USER_ID);
      mockUserRow();

      const { tokens } = await authService.refreshAccessToken(oldToken);

      expect(tokens.refreshToken).not.toBe(oldToken);
      await expect(authService.refreshAccessToken(oldToken)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('leaves exactly one live token in Redis after rotation', async () => {
      const oldToken = await refreshTokenStore.issue(USER_ID);
      mockUserRow();

      await authService.refreshAccessToken(oldToken);

      expect(liveRefreshKeys()).toHaveLength(1);
    });

    it('lets the new token be used for the next rotation', async () => {
      const first = await refreshTokenStore.issue(USER_ID);
      mockUserRow();
      const second = (await authService.refreshAccessToken(first)).tokens
        .refreshToken;
      mockUserRow();

      const third = (await authService.refreshAccessToken(second)).tokens
        .refreshToken;

      expect(third).not.toBe(second);
      expect(liveRefreshKeys()).toHaveLength(1);
    });

    it('revokes the whole refresh family when a rotated token is replayed', async () => {
      const stolen = await refreshTokenStore.issue(USER_ID);
      mockUserRow();
      const rotated = (await authService.refreshAccessToken(stolen)).tokens
        .refreshToken;

      await expect(authService.refreshAccessToken(stolen)).rejects.toThrow(
        UnauthorizedException,
      );

      await expect(authService.refreshAccessToken(rotated)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(liveRefreshKeys()).toHaveLength(0);
    });

    it('rejects a replayed token even when requests race', async () => {
      const token = await refreshTokenStore.issue(USER_ID);
      mockUserRow();
      mockUserRow();

      const results = await Promise.allSettled([
        authService.refreshAccessToken(token),
        authService.refreshAccessToken(token),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    });

    it('throws UnauthorizedException for an unknown refresh token', async () => {
      await expect(
        authService.refreshAccessToken('invalid-token'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws UnauthorizedException for an empty refresh token', async () => {
      await expect(authService.refreshAccessToken('')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('never touches the database for an invalid token', async () => {
      await expect(
        authService.refreshAccessToken('invalid-token'),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException for a token past its Redis TTL', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      try {
        const token = await refreshTokenStore.issue(USER_ID);

        jest.advanceTimersByTime(8 * 86_400 * 1000);

        await expect(authService.refreshAccessToken(token)).rejects.toThrow(
          UnauthorizedException,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('throws UnauthorizedException when the user no longer exists', async () => {
      const token = await refreshTokenStore.issue('deleted-user');
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(authService.refreshAccessToken(token)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('picks up role changes made since the token was issued', async () => {
      const token = await refreshTokenStore.issue(USER_ID);
      mockUserRow({ roles: ['candidate', 'recruiter'] });

      const { tokens } = await authService.refreshAccessToken(token);

      expect(jwtService.verify(tokens.accessToken)!.roles).toEqual([
        'candidate',
        'recruiter',
      ]);
    });
  });

  describe('logout', () => {
    it('revokes the refresh token', async () => {
      const token = await refreshTokenStore.issue(USER_ID);

      await authService.logout(token);

      expect(redis.size).toBe(0);
      await expect(authService.refreshAccessToken(token)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('is a no-op when no token is presented', async () => {
      await expect(authService.logout(null)).resolves.toBeUndefined();
    });

    it('does not throw for an already revoked token', async () => {
      const token = await refreshTokenStore.issue(USER_ID);

      await authService.logout(token);

      await expect(authService.logout(token)).resolves.toBeUndefined();
    });

    it('leaves the sessions on other devices signed in', async () => {
      const phone = await refreshTokenStore.issue(USER_ID);
      const laptop = await refreshTokenStore.issue(USER_ID);
      mockUserRow();

      await authService.logout(phone);

      await expect(
        authService.refreshAccessToken(laptop),
      ).resolves.toBeDefined();
    });
  });

  describe('refreshTtlSeconds', () => {
    it('mirrors the Redis TTL so the cookie cannot outlive the token', () => {
      expect(authService.refreshTtlSeconds).toBe(refreshTokenStore.ttl);
      expect(authService.refreshTtlSeconds).toBe(7 * 86_400);
    });
  });

  describe('validateToken', () => {
    it('returns the payload for a valid token', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockUserRow({ password_hash: passwordHash });

      const { tokens } = await authService.login(
        'test@example.com',
        'password123',
      );
      const payload = authService.validateToken(tokens.accessToken);

      expect(payload).not.toBeNull();
      expect(payload!.sub).toBe(USER_ID);
      expect(payload!.email).toBe('test@example.com');
    });

    it('returns null for an invalid token', () => {
      expect(authService.validateToken('invalid.token.string')).toBeNull();
    });

    it('returns null for a malformed token', () => {
      expect(authService.validateToken('not-a-jwt')).toBeNull();
    });

    it('returns null for a refresh token (it is not a JWT)', async () => {
      const refreshToken = await refreshTokenStore.issue(USER_ID);

      expect(authService.validateToken(refreshToken)).toBeNull();
    });
  });
});
