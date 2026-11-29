import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { AuthService } from '../../src/auth/auth.service';
import type { GoogleClaims } from '../../src/auth/google-id-token.verifier';
import { GoogleSignInUseCase } from '../../src/auth/google-sign-in.use-case';
import type { JwtService } from '../../src/auth/jwt.service';
import type { RefreshTokenStore } from '../../src/auth/refresh-token.store';
import { AuditLogRepository } from '../../src/database/repositories/audit-log.repository';
import { GoogleIdentityRepository } from '../../src/database/repositories/google-identity.repository';
import { UserRepository } from '../../src/database/repositories/user.repository';
import { count, createPgContext, PgContext, resetDatabase } from './setup';

describe('Google sign-in on real PostgreSQL', () => {
  let ctx: PgContext;
  let users: UserRepository;
  let google: GoogleIdentityRepository;
  let useCase: GoogleSignInUseCase;
  let verifier: { verify: jest.Mock };
  let store: { issue: jest.Mock; revokeAll: jest.Mock };

  const claims = (extra: Partial<GoogleClaims> = {}): GoogleClaims => ({
    sub: 'g-sub-1',
    email: 'ann@gmail.com',
    emailVerified: true,
    name: 'Ann Nguyen',
    ...extra,
  });

  const seedUser = async (
    email: string,
    roles: string[],
    passwordHash = 'bcrypt-or-whatever',
  ) => {
    const row = await users.createUser({ email, passwordHash, roles });
    await users.createProfile({ userId: row.id, fullName: 'Seeded' });
    return row;
  };

  beforeAll(async () => {
    ctx = await createPgContext();
    users = new UserRepository(ctx.db);
    google = new GoogleIdentityRepository(ctx.db);
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.db);
    store = {
      issue: jest.fn().mockResolvedValue('refresh-token'),
      revokeAll: jest.fn().mockResolvedValue(undefined),
    };
    verifier = { verify: jest.fn().mockResolvedValue(claims()) };
    const authService = new AuthService(
      { get: () => undefined } as unknown as ConfigService,
      {
        sign: jest.fn().mockReturnValue('access.jwt'),
      } as unknown as JwtService,
      store as unknown as RefreshTokenStore,
      ctx.tx,
      users,
      {} as never,
      {} as never,
    );
    useCase = new GoogleSignInUseCase(
      verifier as never,
      google,
      users,
      ctx.tx,
      new AuditLogRepository(ctx.db),
      store as unknown as RefreshTokenStore,
      authService,
    );
  });

  describe('GoogleIdentityRepository', () => {
    it('links, finds by sub and by user, and enforces uniqueness both ways', async () => {
      const a = await seedUser('a@corp.test', ['candidate']);
      const b = await seedUser('b@corp.test', ['candidate']);
      await google.link({
        userId: a.id,
        googleSub: 's-a',
        email: 'a@corp.test',
      });

      expect((await google.findUserByGoogleSub('s-a'))?.id).toBe(a.id);
      expect(await google.findUserByGoogleSub('unknown')).toBeNull();
      expect(await google.findByUserId(a.id)).toMatchObject({
        google_sub: 's-a',
      });
      // One Google account -> one user.
      await expect(
        google.link({ userId: b.id, googleSub: 's-a', email: 'b@corp.test' }),
      ).rejects.toMatchObject({ code: '23505' });
      // One user -> one Google account.
      await expect(
        google.link({
          userId: a.id,
          googleSub: 's-other',
          email: 'a@corp.test',
        }),
      ).rejects.toMatchObject({ code: '23505' });
    });

    it('exposes the lock state and cascades on user delete', async () => {
      const a = await seedUser('a@corp.test', ['candidate']);
      await google.link({
        userId: a.id,
        googleSub: 's-a',
        email: 'a@corp.test',
      });
      await ctx.db.query('UPDATE users SET disabled_at = NOW() WHERE id = $1', [
        a.id,
      ]);
      expect(
        (await google.findUserByGoogleSub('s-a'))?.disabled_at,
      ).toBeTruthy();

      await ctx.db.query('DELETE FROM users WHERE id = $1', [a.id]);
      expect(await count(ctx.db, 'user_google_identities')).toBe(0);
    });

    it('stamps last_login_at', async () => {
      const a = await seedUser('a@corp.test', ['candidate']);
      await google.link({
        userId: a.id,
        googleSub: 's-a',
        email: 'a@corp.test',
      });
      await google.touchLastLogin('s-a');
      expect(
        await count(
          ctx.db,
          'user_google_identities',
          'last_login_at IS NOT NULL',
        ),
      ).toBe(1);
    });
  });

  it('first sign-in creates user + profile + identity + audit atomically, as candidate only', async () => {
    const result = await useCase.execute('id-token');

    expect(result.user.roles).toEqual(['candidate']);
    const row = await users.findByEmail('ann@gmail.com');
    expect(row?.roles).toEqual(['candidate']);
    expect(await bcrypt.compare('x', row!.password_hash)).toBe(false);
    expect((await users.findProfile(row!.id))?.full_name).toBe('Ann Nguyen');
    expect((await google.findByUserId(row!.id))?.google_sub).toBe('g-sub-1');
    expect(
      await count(ctx.db, 'audit_logs', `action = 'auth.google_signup'`),
    ).toBe(1);
    expect(store.issue).toHaveBeenCalledWith(row!.id);
  });

  it('second sign-in reuses the same user (by sub), even if the Google email changed', async () => {
    await useCase.execute('id-token');
    verifier.verify.mockResolvedValue(claims({ email: 'ann.new@gmail.com' }));

    await useCase.execute('id-token');

    expect(
      await count(ctx.db, 'users', 'email <> $1', ['admin@example.com']),
    ).toBe(1);
    expect(await count(ctx.db, 'user_google_identities')).toBe(1);
  });

  it('links an existing password account, invalidates its password and revokes sessions', async () => {
    const hash = await bcrypt.hash('hunter2-hunter2', 4);
    const existing = await seedUser('ann@gmail.com', ['candidate'], hash);

    const result = await useCase.execute('id-token');

    expect(result.user.id).toBe(existing.id);
    const after = await users.findByEmail('ann@gmail.com');
    expect(await bcrypt.compare('hunter2-hunter2', after!.password_hash)).toBe(
      false,
    );
    expect((await google.findByUserId(existing.id))?.google_sub).toBe(
      'g-sub-1',
    );
    expect(store.revokeAll).toHaveBeenCalledWith(existing.id);
    expect(
      await count(ctx.db, 'audit_logs', `action = 'auth.google_linked'`),
    ).toBe(1);
    expect(
      await count(ctx.db, 'users', 'email <> $1', ['admin@example.com']),
    ).toBe(1);
  });

  it('matches the existing account case-insensitively', async () => {
    const existing = await seedUser('Ann@Gmail.com', ['candidate']);

    const result = await useCase.execute('id-token');

    expect(result.user.id).toBe(existing.id);
    expect(await count(ctx.db, 'user_google_identities')).toBe(1);
  });

  it('refuses a locked account with 403 and writes nothing', async () => {
    const existing = await seedUser('ann@gmail.com', ['candidate']);
    await ctx.db.query('UPDATE users SET disabled_at = NOW() WHERE id = $1', [
      existing.id,
    ]);

    await expect(useCase.execute('id-token')).rejects.toThrow(
      new ForbiddenException('Account disabled'),
    );
    expect(await count(ctx.db, 'user_google_identities')).toBe(0);
    expect(store.issue).not.toHaveBeenCalled();
    const after = await users.findByEmail('ann@gmail.com');
    expect(after?.password_hash).toBe('bcrypt-or-whatever');
  });

  it('a linked locked account is refused on the sub path too', async () => {
    const existing = await seedUser('ann@gmail.com', ['candidate']);
    await google.link({
      userId: existing.id,
      googleSub: 'g-sub-1',
      email: 'ann@gmail.com',
    });
    await ctx.db.query('UPDATE users SET disabled_at = NOW() WHERE id = $1', [
      existing.id,
    ]);
    await expect(useCase.execute('id-token')).rejects.toThrow(
      'Account disabled',
    );
    expect(store.issue).not.toHaveBeenCalled();
  });

  it('never links an admin or a public-email recruiter, and leaves both untouched', async () => {
    await seedUser('ann@gmail.com', ['candidate', 'recruiter']);
    await expect(useCase.execute('id-token')).rejects.toThrow(
      ForbiddenException,
    );

    await seedUser('root@corp.test', ['admin']);
    verifier.verify.mockResolvedValue(claims({ email: 'root@corp.test' }));
    await expect(useCase.execute('id-token')).rejects.toThrow(
      ForbiddenException,
    );

    expect(await count(ctx.db, 'user_google_identities')).toBe(0);
    expect(await count(ctx.db, 'users', `password_hash LIKE '!google:%'`)).toBe(
      0,
    );
  });

  it('two concurrent first sign-ins of one Google account yield one user', async () => {
    const results = await Promise.all([
      useCase.execute('id-token'),
      useCase.execute('id-token'),
    ]);
    expect(results[0].user.id).toBe(results[1].user.id);
    expect(await count(ctx.db, 'user_google_identities')).toBe(1);
  });
});
