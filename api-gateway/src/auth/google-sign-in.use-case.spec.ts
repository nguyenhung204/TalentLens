import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import type { GoogleClaims } from './google-id-token.verifier';
import { GoogleSignInUseCase } from './google-sign-in.use-case';
import { JwtService } from './jwt.service';
import { RefreshTokenStore } from './refresh-token.store';
import { FakeRedis } from './__tests__/fake-redis';

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const NEW_ID = '660e8400-e29b-41d4-a716-446655440001';

const claims = (extra: Partial<GoogleClaims> = {}): GoogleClaims => ({
  sub: 'g-sub-1',
  email: 'ann@gmail.com',
  emailVerified: true,
  name: 'Ann',
  ...extra,
});

const account = (extra: Record<string, unknown> = {}) => ({
  id: USER_ID,
  email: 'ann@gmail.com',
  roles: ['candidate'],
  disabled_at: null,
  ...extra,
});

/** Google sign-in with every collaborator mocked: no database, no network. */
describe('GoogleSignInUseCase', () => {
  let redis: FakeRedis;
  let store: RefreshTokenStore;
  let verifier: {
    verify: jest.Mock;
    enabled: boolean;
    clientId: string | null;
  };
  let google: Record<string, jest.Mock>;
  let userRepo: Record<string, jest.Mock>;
  let audit: { insertAdminEntry: jest.Mock };
  let useCase: GoogleSignInUseCase;
  const client = {};

  beforeEach(() => {
    const config = new ConfigService({ JWT_REFRESH_EXPIRY_DAYS: 7 });
    redis = new FakeRedis();
    store = new RefreshTokenStore(redis.asRedis(), config);
    verifier = {
      verify: jest.fn().mockResolvedValue(claims()),
      enabled: true,
      clientId: 'cid',
    };
    google = {
      findUserByGoogleSub: jest.fn().mockResolvedValue(null),
      findByUserId: jest.fn().mockResolvedValue(null),
      link: jest.fn().mockResolvedValue(undefined),
      touchLastLogin: jest.fn().mockResolvedValue(undefined),
    };
    userRepo = {
      findForUpdateByEmail: jest.fn().mockResolvedValue(null),
      findById: jest.fn((id: string) =>
        Promise.resolve(account({ id, roles: currentRoles })),
      ),
      createUser: jest.fn().mockResolvedValue({
        id: NEW_ID,
        email: 'ann@gmail.com',
        roles: ['candidate'],
      }),
      createProfile: jest.fn().mockResolvedValue(undefined),
      linkCandidateByEmail: jest.fn().mockResolvedValue(undefined),
      updatePasswordHash: jest.fn().mockResolvedValue(undefined),
      touchLastLogin: jest.fn().mockResolvedValue(undefined),
    };
    audit = { insertAdminEntry: jest.fn().mockResolvedValue(undefined) };
    currentRoles = ['candidate'];
    const authService = new AuthService(
      config,
      new JwtService(config),
      store,
      {} as never,
      userRepo as never,
      {} as never,
      {} as never,
    );
    useCase = new GoogleSignInUseCase(
      verifier as never,
      google as never,
      userRepo as never,
      { execute: (fn: (c: unknown) => unknown) => fn(client) } as never,
      audit as never,
      store,
      authService,
    );
  });
  let currentRoles: string[] = ['candidate'];

  it('signs a returning linked user in (identity by sub)', async () => {
    google.findUserByGoogleSub.mockResolvedValue(account());

    const result = await useCase.execute('id-token');

    expect(result.user).toMatchObject({ id: USER_ID, roles: ['candidate'] });
    expect(result.tokens.accessToken).toEqual(expect.any(String));
    expect(redis.keys().length).toBeGreaterThan(0);
    expect(userRepo.findForUpdateByEmail).not.toHaveBeenCalled();
    expect(google.link).not.toHaveBeenCalled();
    expect(audit.insertAdminEntry).not.toHaveBeenCalled();
  });

  it('creates a candidate (never recruiter/admin) for a new Google user', async () => {
    const result = await useCase.execute('id-token');

    expect(userRepo.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'ann@gmail.com', roles: ['candidate'] }),
      client,
    );
    const { passwordHash } = userRepo.createUser.mock.calls[0][0] as {
      passwordHash: string;
    };
    expect(await bcrypt.compare('anything', passwordHash)).toBe(false);
    expect(userRepo.createProfile).toHaveBeenCalledWith(
      { userId: NEW_ID, fullName: 'Ann' },
      client,
    );
    expect(google.link).toHaveBeenCalledWith(
      { userId: NEW_ID, googleSub: 'g-sub-1', email: 'ann@gmail.com' },
      client,
    );
    expect(audit.insertAdminEntry).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.google_signup' }),
      client,
    );
    expect(result.user.roles).toEqual(['candidate']);
  });

  it('falls back to the email local part when Google gives no name', async () => {
    verifier.verify.mockResolvedValue(claims({ name: null }));
    await useCase.execute('id-token');
    expect(userRepo.createProfile).toHaveBeenCalledWith(
      { userId: NEW_ID, fullName: 'ann' },
      client,
    );
  });

  describe('linking an existing email/password account', () => {
    beforeEach(() => {
      userRepo.findForUpdateByEmail.mockResolvedValue(account());
    });

    it('links on a verified matching email, kills the old password and revokes refresh tokens', async () => {
      const stale = await store.issue(USER_ID);

      const result = await useCase.execute('id-token');

      expect(google.link).toHaveBeenCalledWith(
        { userId: USER_ID, googleSub: 'g-sub-1', email: 'ann@gmail.com' },
        client,
      );
      const [, hash] = userRepo.updatePasswordHash.mock.calls[0] as [
        string,
        string,
      ];
      expect(await bcrypt.compare('password123', hash)).toBe(false);
      expect(await store.consume(stale)).toBeNull();
      expect(audit.insertAdminEntry).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'auth.google_linked' }),
        client,
      );
      // The fresh session issued after the revocation still works.
      expect(await store.consume(result.tokens.refreshToken)).toBe(USER_ID);
    });

    it('refuses to re-point an account already linked to another Google identity', async () => {
      google.findByUserId.mockResolvedValue({ user_id: USER_ID });
      await expect(useCase.execute('id-token')).rejects.toThrow(
        ForbiddenException,
      );
      expect(google.link).not.toHaveBeenCalled();
    });
  });

  it('rejects an unverified email before touching any account', async () => {
    verifier.verify.mockResolvedValue(claims({ emailVerified: false }));
    await expect(useCase.execute('id-token')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(google.findUserByGoogleSub).not.toHaveBeenCalled();
    expect(userRepo.createUser).not.toHaveBeenCalled();
  });

  it('propagates an invalid token (bad aud / expired / bad signature)', async () => {
    verifier.verify.mockRejectedValue(
      new UnauthorizedException('Invalid Google credential'),
    );
    await expect(useCase.execute('x')).rejects.toThrow(
      'Invalid Google credential',
    );
    expect(userRepo.createUser).not.toHaveBeenCalled();
  });

  it('answers 503 when Google sign-in is not configured', async () => {
    verifier.verify.mockRejectedValue(
      new ServiceUnavailableException('Google sign-in is not configured'),
    );
    await expect(useCase.execute('x')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  describe('locked accounts', () => {
    it('refuses a linked locked user with 403 Account disabled and issues nothing', async () => {
      google.findUserByGoogleSub.mockResolvedValue(
        account({ disabled_at: new Date() }),
      );
      const attempt = useCase.execute('id-token');
      await expect(attempt).rejects.toThrow(ForbiddenException);
      await expect(attempt).rejects.toThrow('Account disabled');
      expect(redis.keys()).toHaveLength(0);
      expect(userRepo.touchLastLogin).not.toHaveBeenCalled();
    });

    it('refuses to link a locked password account (403, nothing written)', async () => {
      userRepo.findForUpdateByEmail.mockResolvedValue(
        account({ disabled_at: new Date() }),
      );
      await expect(useCase.execute('id-token')).rejects.toThrow(
        'Account disabled',
      );
      expect(google.link).not.toHaveBeenCalled();
      expect(userRepo.updatePasswordHash).not.toHaveBeenCalled();
    });

    it('catches a lock committed between the lookup and signing (B6 re-read)', async () => {
      google.findUserByGoogleSub.mockResolvedValue(account());
      userRepo.findById.mockResolvedValue(account({ disabled_at: new Date() }));
      await expect(useCase.execute('id-token')).rejects.toThrow(
        'Account disabled',
      );
      expect(redis.keys()).toHaveLength(0);
    });
  });

  describe('role rules', () => {
    it('never uses Google for admin accounts', async () => {
      google.findUserByGoogleSub.mockResolvedValue(
        account({ roles: ['candidate', 'admin'] }),
      );
      await expect(useCase.execute('id-token')).rejects.toThrow(
        ForbiddenException,
      );
      userRepo.findForUpdateByEmail.mockResolvedValue(
        account({ roles: ['admin'], email: 'root@corp.vn' }),
      );
      google.findUserByGoogleSub.mockResolvedValue(null);
      verifier.verify.mockResolvedValue(claims({ email: 'root@corp.vn' }));
      await expect(useCase.execute('id-token')).rejects.toThrow(
        ForbiddenException,
      );
      expect(google.link).not.toHaveBeenCalled();
    });

    it('does not let a recruiter on a public-provider email in through Google', async () => {
      userRepo.findForUpdateByEmail.mockResolvedValue(
        account({ roles: ['candidate', 'recruiter'] }),
      );
      await expect(useCase.execute('id-token')).rejects.toThrow(
        ForbiddenException,
      );
      expect(google.link).not.toHaveBeenCalled();
    });

    it('lets a recruiter with a corporate email link and sign in, roles unchanged', async () => {
      currentRoles = ['candidate', 'recruiter'];
      userRepo.findForUpdateByEmail.mockResolvedValue(
        account({ roles: currentRoles, email: 'hr@acme-corp.vn' }),
      );
      verifier.verify.mockResolvedValue(claims({ email: 'hr@acme-corp.vn' }));
      const result = await useCase.execute('id-token');
      expect(result.user.roles).toEqual(['candidate', 'recruiter']);
      expect(userRepo.createUser).not.toHaveBeenCalled();
    });
  });

  it('resolves a lost first-sign-in race (unique violation) to the winner', async () => {
    userRepo.createUser.mockRejectedValue({ code: '23505' });
    google.findUserByGoogleSub
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(account());
    const result = await useCase.execute('id-token');
    expect(result.user.id).toBe(USER_ID);
  });

  it('publicConfig mirrors the verifier', () => {
    expect(useCase.publicConfig()).toEqual({ enabled: true, clientId: 'cid' });
  });
});
