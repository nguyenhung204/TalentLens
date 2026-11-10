import { AdminAuditService } from '../../src/admin-ops/admin-audit.service';
import { ChangeUserRolesUseCase } from '../../src/admin-users/application/change-user-roles.use-case';
import { GetUserUseCase } from '../../src/admin-users/application/get-user.use-case';
import { ListUsersUseCase } from '../../src/admin-users/application/list-users.use-case';
import { LockUserUseCase } from '../../src/admin-users/application/lock-user.use-case';
import { UnlockUserUseCase } from '../../src/admin-users/application/unlock-user.use-case';
import { AdminUserRepository } from '../../src/database/repositories/admin-user.repository';
import { AuditLogRepository } from '../../src/database/repositories/audit-log.repository';
import { UserRepository } from '../../src/database/repositories/user.repository';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

const SEED_ADMIN = 'admin@example.com';

/** Users & roles, account lock, last-admin guard (job 005 P4) on real PostgreSQL. */
describe('admin users console SQL (job 005 P4)', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let repo: AdminUserRepository;
  let revocation: { revoke: jest.Mock; releaseLockSkew: jest.Mock };
  let roles: ChangeUserRolesUseCase;
  let lock: LockUserUseCase;
  let unlock: UnlockUserUseCase;

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
  });
  afterAll(async () => {
    await restoreSeedAdmin();
    await ctx.close();
  });
  beforeEach(async () => {
    await resetDatabase(ctx.db);
    // The seed admin survives resets: take it out of the active-admin set so
    // each test controls exactly who the active admins are.
    await ctx.db.query(
      `UPDATE users SET disabled_at = NOW() WHERE email = $1`,
      [SEED_ADMIN],
    );
    repo = new AdminUserRepository(ctx.db);
    const audit = new AdminAuditService(new AuditLogRepository(ctx.db));
    const getUser = new GetUserUseCase(repo);
    revocation = {
      revoke: jest.fn().mockResolvedValue('done'),
      releaseLockSkew: jest.fn().mockResolvedValue(undefined),
    };
    roles = new ChangeUserRolesUseCase(
      ctx.tx,
      repo,
      audit,
      revocation as never,
      getUser,
    );
    lock = new LockUserUseCase(
      ctx.tx,
      repo,
      audit,
      revocation as never,
      getUser,
      { disconnectUser: jest.fn() } as never,
    );
    unlock = new UnlockUserUseCase(
      ctx.tx,
      repo,
      audit,
      getUser,
      revocation as never,
    );
  });
  afterEach(restoreSeedAdmin);

  async function restoreSeedAdmin() {
    await ctx.db.query(
      `UPDATE users SET disabled_at = NULL, disabled_by = NULL, disabled_reason = NULL
        WHERE email = $1`,
      [SEED_ADMIN],
    );
  }

  const audits = (action: string, entityId: string) =>
    count(ctx.db, 'audit_logs', 'action = $1 AND entity_id = $2', [
      action,
      entityId,
    ]);

  const activeAdmins = () =>
    count(ctx.db, 'users', `'admin' = ANY(roles) AND disabled_at IS NULL`);

  it('two concurrent cross-demotions: exactly one wins, one LAST_ADMIN, one admin left (AC4.4)', async () => {
    const a = await fx.user('a@pgtest.dev', ['admin']);
    const b = await fx.user('b@pgtest.dev', ['admin']);
    // Demote to recruiter: an empty role set is NO_ROLES since job 006.
    const results = await Promise.allSettled([
      roles.execute(a.id, b.id, { admin: false, recruiter: true }),
      roles.execute(b.id, a.id, { admin: false, recruiter: true }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'LAST_ADMIN' }),
    });
    expect(await activeAdmins()).toBe(1);
    expect(
      await count(ctx.db, 'audit_logs', `action = 'admin_user.roles_change'`),
    ).toBe(1);
  });

  it('A locks B (two admins): B is no longer active; a second lock writes nothing (AC4.4/4.6)', async () => {
    const a = await fx.user('a@pgtest.dev', ['admin']);
    const b = await fx.user('b@pgtest.dev', ['admin']);
    const result = await lock.execute(a.id, b.id, 'test');
    expect(result.user.disabledAt).not.toBeNull();
    expect(result.user.disabledReason).toBe('test');
    expect(await activeAdmins()).toBe(1);
    expect(await audits('admin_user.lock', b.id)).toBe(1);

    await lock.execute(a.id, b.id, 'again');
    expect(await audits('admin_user.lock', b.id)).toBe(1);

    const disabledBy = await ctx.db.query<{ disabled_by: string }>(
      `SELECT disabled_by FROM users WHERE id = $1`,
      [b.id],
    );
    expect(disabledBy.rows[0].disabled_by).toBe(a.id);
  });

  it('LAST_ADMIN and SELF_TARGET roll back with zero audit rows (AC4.6)', async () => {
    const a = await fx.user('a@pgtest.dev', ['admin']);
    const b = await fx.user('b@pgtest.dev', ['admin']);
    await lock.execute(a.id, b.id, 'test');
    await expect(lock.execute(b.id, a.id, 'revenge')).rejects.toMatchObject({
      status: 409,
    });
    await expect(lock.execute(a.id, a.id, 'self')).rejects.toMatchObject({
      status: 409,
    });
    expect(await audits('admin_user.lock', a.id)).toBe(0);
    expect(await activeAdmins()).toBe(1);
  });

  it('role change keeps candidate and audits before/after; unlock audits once (AC4.5/4.6)', async () => {
    const a = await fx.user('a@pgtest.dev', ['admin']);
    const u = await fx.user('u@pgtest.dev', ['candidate']);
    const { user } = await roles.execute(a.id, u.id, {
      admin: false,
      recruiter: true,
    });
    expect(user.roles).toEqual(['candidate', 'recruiter']);
    expect(revocation.revoke).toHaveBeenCalledWith(u.id, { lock: false });
    const row = await ctx.db.query<{
      payload: { before: string[]; after: string[] };
    }>(
      `SELECT payload FROM audit_logs WHERE action = 'admin_user.roles_change' AND entity_id = $1`,
      [u.id],
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0].payload).toEqual({
      before: ['candidate'],
      after: ['candidate', 'recruiter'],
    });

    await lock.execute(a.id, u.id, 'spam');
    await unlock.execute(a.id, u.id);
    await unlock.execute(a.id, u.id);
    expect(await audits('admin_user.unlock', u.id)).toBe(1);
    expect(revocation.releaseLockSkew).toHaveBeenCalledTimes(1);
    const view = await new GetUserUseCase(repo).execute(u.id);
    expect(view.disabledAt).toBeNull();
  });

  it('list filters by q/role/status, escapes % and _, pages with total (AC4.8)', async () => {
    for (let i = 0; i < 25; i++) {
      await fx.user(`ann${String(i).padStart(2, '0')}@pgtest.dev`, [
        'candidate',
        'recruiter',
      ]);
    }
    await fx.user('a_b@pgtest.dev', ['candidate']);
    await fx.user('axb@pgtest.dev', ['candidate']);
    const ann3 = (
      await ctx.db.query<{ id: string }>(
        `SELECT id FROM users WHERE email = 'ann03@pgtest.dev'`,
      )
    ).rows[0].id;
    await ctx.db.query(`UPDATE users SET disabled_at = NOW() WHERE id = $1`, [
      ann3,
    ]);
    await ctx.db.query(
      `INSERT INTO profiles (user_id, full_name) VALUES ($1, 'Ann Three')`,
      [ann3],
    );

    const list = new ListUsersUseCase(repo);
    const active = await list.execute({
      q: 'ann',
      role: 'recruiter',
      status: 'active',
      page: 1,
      pageSize: 20,
    });
    expect(active.total).toBe(24);
    expect(active.items).toHaveLength(20);
    expect(active.totalPages).toBe(2);
    expect(active.items.every((u) => u.disabledAt === null)).toBe(true);

    const page2 = await list.execute({
      q: 'ann',
      role: 'recruiter',
      status: 'active',
      page: 2,
    });
    expect(page2.items).toHaveLength(4);
    const past = await list.execute({ q: 'ann', page: 9 });
    expect(past).toMatchObject({ items: [], total: 25 });

    const byName = await list.execute({ q: 'three', status: 'disabled' });
    expect(byName.items.map((u) => u.email)).toEqual(['ann03@pgtest.dev']);
    expect(byName.items[0].fullName).toBe('Ann Three');

    const escaped = await list.execute({ q: 'a_b' });
    expect(escaped.items.map((u) => u.email)).toEqual(['a_b@pgtest.dev']);
  });

  it('organizations preview holds at most 3 orgs plus the full count', async () => {
    const u = await fx.user('owner@pgtest.dev', ['candidate', 'recruiter']);
    for (let i = 0; i < 4; i++) await fx.org(u.id);
    const view = await new GetUserUseCase(repo).execute(u.id);
    expect(view.organizations).toHaveLength(3);
    expect(view.organizationCount).toBe(4);
    expect(view.organizations[0]).toEqual(
      expect.objectContaining({ role: 'owner' }),
    );
  });

  it('touchLastLogin stamps last_login_at close to NOW() (AC4.7)', async () => {
    const u = await fx.user();
    expect(
      (await new GetUserUseCase(repo).execute(u.id)).lastLoginAt,
    ).toBeNull();
    await new UserRepository(ctx.db).touchLastLogin(u.id);
    const drift = await ctx.db.query<{ s: number }>(
      `SELECT ABS(EXTRACT(EPOCH FROM (NOW() - last_login_at)))::float AS s FROM users WHERE id = $1`,
      [u.id],
    );
    expect(drift.rows[0].s).toBeLessThan(5);
  });
});
