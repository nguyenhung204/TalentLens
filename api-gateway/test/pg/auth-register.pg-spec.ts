import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../../src/auth/auth.service';
import type { RegisterDto } from '../../src/auth/dto/register.dto';
import { JwtService } from '../../src/auth/jwt.service';
import type { PasswordResetTokenStore } from '../../src/auth/password-reset-token.store';
import type { RefreshTokenStore } from '../../src/auth/refresh-token.store';
import { OrganizationRepository } from '../../src/database/repositories/organization.repository';
import { UserRepository } from '../../src/database/repositories/user.repository';
import { count, createPgContext, PgContext, resetDatabase } from './setup';

describe('AuthService.register on real PostgreSQL', () => {
  let ctx: PgContext;
  let service: AuthService;

  const buildService = (userRepo: UserRepository) =>
    new AuthService(
      { get: () => undefined } as unknown as ConfigService,
      {
        sign: jest.fn().mockReturnValue('access.jwt'),
      } as unknown as JwtService,
      {
        issue: jest.fn().mockResolvedValue('refresh-token'),
      } as unknown as RefreshTokenStore,
      ctx.tx,
      userRepo,
      new OrganizationRepository(ctx.db),
      {} as unknown as PasswordResetTokenStore,
    );

  const hr = (overrides: Partial<RegisterDto> = {}): RegisterDto => ({
    email: 'boss@acme-corp.test',
    password: 'correct-horse',
    account_type: 'hr',
    full_name: 'Boss Person',
    company_name: 'Acme Corp',
    ...overrides,
  });

  const candidate = (overrides: Partial<RegisterDto> = {}): RegisterDto => ({
    email: 'cand@gmail.com',
    password: 'correct-horse',
    account_type: 'candidate',
    full_name: 'Cand Idate',
    ...overrides,
  });

  const userCount = () =>
    count(ctx.db, 'users', 'email <> $1', ['admin@example.com']);

  beforeAll(async () => {
    ctx = await createPgContext();
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.db);
    service = buildService(new UserRepository(ctx.db));
  });

  it('HR registration writes user, profile, organization and owner membership together', async () => {
    const result = await service.register(hr());

    expect(result.user.roles).toEqual(['candidate', 'recruiter']);
    expect(await userCount()).toBe(1);
    expect(await count(ctx.db, 'profiles')).toBe(1);
    const org = await ctx.db.query<{ slug: string; email_domain: string }>(
      `SELECT slug, email_domain FROM organizations`,
    );
    expect(org.rows).toHaveLength(1);
    expect(org.rows[0].email_domain).toBe('acme-corp.test');
    expect(org.rows[0].slug).toMatch(/^acme-corp-[a-z0-9]+$/);
    const member = await ctx.db.query<{ role: string; user_id: string }>(
      `SELECT role, user_id FROM organization_members`,
    );
    expect(member.rows).toEqual([{ role: 'owner', user_id: result.user.id }]);
  });

  it('candidate registration writes user + profile and links pre-existing candidate records by email (case-insensitive)', async () => {
    const owner = await ctx.db.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, roles) VALUES ('o@o.test','x','{recruiter}') RETURNING id`,
    );
    const org = await ctx.db.query<{ id: string }>(
      `INSERT INTO organizations (name, slug) VALUES ('O','o') RETURNING id`,
    );
    await ctx.db.query(
      `INSERT INTO organization_members (org_id, user_id, role) VALUES ($1,$2,'owner')`,
      [org.rows[0].id, owner.rows[0].id],
    );
    await ctx.db.query(
      `INSERT INTO candidates (organization_id, email, full_name) VALUES
         ($1, 'Cand@Gmail.com', 'Pre'), ($1, 'other@gmail.com', 'Other')`,
      [org.rows[0].id],
    );

    const result = await service.register(candidate());

    expect(
      await count(ctx.db, 'profiles', 'user_id = $1', [result.user.id]),
    ).toBe(1);
    const linked = await ctx.db.query<{
      email: string;
      user_id: string | null;
    }>(`SELECT email, user_id FROM candidates ORDER BY email`);
    expect(linked.rows).toEqual([
      { email: 'Cand@Gmail.com', user_id: result.user.id },
      { email: 'other@gmail.com', user_id: null },
    ]);
  });

  it('a duplicate e-mail is a 409 and leaves no partial records', async () => {
    await service.register(candidate());
    const before = {
      users: await userCount(),
      profiles: await count(ctx.db, 'profiles'),
    };

    await expect(service.register(candidate())).rejects.toThrow(
      new ConflictException('Email already registered'),
    );
    expect({
      users: await userCount(),
      profiles: await count(ctx.db, 'profiles'),
    }).toEqual(before);
  });

  it('the same company name registered twice gets distinct slugs (both succeed)', async () => {
    await service.register(hr());
    await service.register(hr({ email: 'second@acme-corp.test' }));
    const slugs = await ctx.db.query<{ slug: string }>(
      `SELECT slug FROM organizations`,
    );
    expect(new Set(slugs.rows.map((r) => r.slug)).size).toBe(2);
    expect(await userCount()).toBe(2);
  });

  it('a failure after user, profile and organization were written (owner link) rolls all of them back', async () => {
    const orgRepo = new OrganizationRepository(ctx.db);
    jest
      .spyOn(orgRepo, 'addOwner')
      .mockRejectedValueOnce(new Error('owner link failed'));
    const failing = new AuthService(
      { get: () => undefined } as unknown as ConfigService,
      { sign: jest.fn() } as unknown as JwtService,
      { issue: jest.fn() } as unknown as RefreshTokenStore,
      ctx.tx,
      new UserRepository(ctx.db),
      orgRepo,
      {} as unknown as PasswordResetTokenStore,
    );

    await expect(failing.register(hr())).rejects.toThrow('owner link failed');
    expect(await userCount()).toBe(0);
    expect(await count(ctx.db, 'profiles')).toBe(0);
    expect(await count(ctx.db, 'organizations')).toBe(0);
    expect(await count(ctx.db, 'organization_members')).toBe(0);
  });

  it('two racing registrations of the same e-mail yield one user and one 409', async () => {
    const results = await Promise.allSettled([
      service.register(candidate()),
      service.register(candidate()),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(await userCount()).toBe(1);
    expect(await count(ctx.db, 'profiles')).toBe(1);
  });

  it('a validation failure inside the transaction (public e-mail domain for HR) leaves nothing behind', async () => {
    await expect(
      service.register(hr({ email: 'boss@gmail.com' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await userCount()).toBe(0);
    expect(await count(ctx.db, 'organizations')).toBe(0);
  });

  it('a failure after the user insert (profile write) rolls the user back', async () => {
    const repo = new UserRepository(ctx.db);
    jest
      .spyOn(repo, 'createProfile')
      .mockRejectedValueOnce(new Error('profile write failed'));
    const failing = buildService(repo);

    await expect(failing.register(candidate())).rejects.toThrow(
      'profile write failed',
    );
    expect(await userCount()).toBe(0);
    expect(await count(ctx.db, 'profiles')).toBe(0);
  });
});
