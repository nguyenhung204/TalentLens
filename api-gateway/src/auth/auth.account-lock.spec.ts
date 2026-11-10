import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { JwtService } from './jwt.service';
import { RefreshTokenStore } from './refresh-token.store';
import { FakeRedis } from './__tests__/fake-redis';

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';

/** Account lock + last login on the login / refresh paths (job 005 P4). */
describe('AuthService account lock', () => {
  let redis: FakeRedis;
  let store: RefreshTokenStore;
  let userRepo: Record<string, jest.Mock>;
  let service: AuthService;
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await bcrypt.hash('password123', 4);
  });

  beforeEach(() => {
    const config = new ConfigService({ JWT_REFRESH_EXPIRY_DAYS: 7 });
    redis = new FakeRedis();
    store = new RefreshTokenStore(redis.asRedis(), config);
    userRepo = {
      findByEmail: jest.fn(),
      // Post-signature re-read (B6) sees the same active row by default.
      findById: jest.fn(() => Promise.resolve(row())),
      touchLastLogin: jest.fn().mockResolvedValue(undefined),
      linkCandidateByEmail: jest.fn().mockResolvedValue(undefined),
    };
    service = new AuthService(
      config,
      new JwtService(config),
      store,
      {} as never,
      userRepo as never,
      {} as never,
      {} as never,
    );
  });

  const row = (extra: Record<string, unknown> = {}) => ({
    id: USER_ID,
    email: 'r@corp.vn',
    roles: ['recruiter'],
    password_hash: passwordHash,
    disabled_at: null,
    ...extra,
  });

  it('login of a locked account with the right password answers 403 Account disabled', async () => {
    userRepo.findByEmail.mockResolvedValue(row({ disabled_at: new Date() }));
    const attempt = service.login('r@corp.vn', 'password123');
    await expect(attempt).rejects.toThrow(ForbiddenException);
    await expect(attempt).rejects.toThrow('Account disabled');
    expect(redis.keys()).toHaveLength(0);
    expect(userRepo.touchLastLogin).not.toHaveBeenCalled();
  });

  it('a wrong password on a locked account still answers 401 (no lock-state probing)', async () => {
    userRepo.findByEmail.mockResolvedValue(row({ disabled_at: new Date() }));
    await expect(service.login('r@corp.vn', 'nope')).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('a successful login stamps last_login_at (AC4.7)', async () => {
    userRepo.findByEmail.mockResolvedValue(row());
    await service.login('r@corp.vn', 'password123');
    expect(userRepo.touchLastLogin).toHaveBeenCalledWith(USER_ID);
  });

  it('a failing last-login stamp never fails the login', async () => {
    userRepo.findByEmail.mockResolvedValue(row());
    userRepo.touchLastLogin.mockRejectedValue(new Error('db down'));
    await expect(
      service.login('r@corp.vn', 'password123'),
    ).resolves.toHaveProperty('tokens');
  });

  it('refresh of a locked account answers 401 and drops every refresh token (AC4.1)', async () => {
    const first = await store.issue(USER_ID);
    await store.issue(USER_ID);
    userRepo.findById.mockResolvedValue(row({ disabled_at: new Date() }));
    await expect(service.refreshAccessToken(first)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(redis.keys().filter((k) => k.startsWith('refresh_token:'))).toEqual(
      [],
    );
  });

  it('access tokens carry a millisecond issue time', async () => {
    userRepo.findByEmail.mockResolvedValue(row());
    const before = Date.now();
    const { tokens } = await service.login('r@corp.vn', 'password123');
    const payload = JSON.parse(
      Buffer.from(tokens.accessToken.split('.')[1], 'base64url').toString(),
    ) as { iat: number; iat_ms: number };
    expect(payload.iat_ms).toBeGreaterThanOrEqual(before);
    expect(Math.floor(payload.iat_ms / 1000)).toBe(payload.iat);
  });
});
