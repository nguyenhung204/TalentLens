import { GetOrganizationUseCase } from '../../src/admin-users/application/get-organization.use-case';
import { ListOrganizationMembersUseCase } from '../../src/admin-users/application/list-organization-members.use-case';
import { ListOrganizationsUseCase } from '../../src/admin-users/application/list-organizations.use-case';
import { AdminOrganizationRepository } from '../../src/database/repositories/admin-organization.repository';
import { createPgContext, Fixtures, PgContext, resetDatabase } from './setup';

/** Organizations with counts and members (job 005 P5) on real PostgreSQL. */
describe('admin organizations SQL (job 005 P5)', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let list: ListOrganizationsUseCase;
  let get: GetOrganizationUseCase;
  let members: ListOrganizationMembersUseCase;

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await resetDatabase(ctx.db);
    const repo = new AdminOrganizationRepository(ctx.db);
    list = new ListOrganizationsUseCase(repo);
    get = new GetOrganizationUseCase(repo);
    members = new ListOrganizationMembersUseCase(repo, get);
  });

  /** Org X: 3 members, 2 campaigns, 5 sessions. Org Y: 1 / 0 / 0. */
  async function seed() {
    const owner = await fx.user('owner@x.dev', ['candidate', 'recruiter']);
    const x = await fx.org(owner.id);
    for (const email of ['hr1@x.dev', 'hr2@x.dev']) {
      const hr = await fx.user(email, ['candidate', 'recruiter']);
      await ctx.db.query(
        `INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, 'hr')`,
        [x, hr.id],
      );
    }
    await ctx.db.query(
      `UPDATE users SET disabled_at = NOW() WHERE email = 'hr2@x.dev'`,
    );
    const jd = await fx.jobDescription(owner.id);
    const c1 = await fx.campaign(x, owner.id, jd);
    const c2 = await fx.campaign(x, owner.id, jd);
    const candidate = await fx.user('cand@x.dev');
    for (const campaign of [c1, c1, c1, c2, c2]) {
      const s = await fx.session(candidate.id, jd, 'completed');
      await ctx.db.query(
        `UPDATE interview_sessions SET campaign_id = $2 WHERE id = $1`,
        [s, campaign],
      );
    }
    // A session without a campaign belongs to no organization.
    await fx.session(candidate.id, jd, 'completed');
    const yOwner = await fx.user('owner@y.dev', ['candidate', 'recruiter']);
    const y = await fx.org(yOwner.id);
    return { x, y };
  }

  it('counts members, campaigns and sessions per organization (AC5.1)', async () => {
    const { x, y } = await seed();
    const page = await list.execute({ page: 1, pageSize: 20 });
    expect(page.total).toBe(2);
    const byId = new Map(page.items.map((o) => [o.id, o]));
    expect(byId.get(x)).toMatchObject({
      memberCount: 3,
      campaignCount: 2,
      sessionCount: 5,
    });
    expect(byId.get(x)?.lastSessionAt).not.toBeNull();
    expect(byId.get(y)).toMatchObject({
      memberCount: 1,
      campaignCount: 0,
      sessionCount: 0,
      lastSessionAt: null,
    });
    expect(await get.execute(x)).toMatchObject({
      memberCount: 3,
      sessionCount: 5,
    });
  });

  it('pages and searches organizations; past the end keeps the total', async () => {
    await seed();
    const first = await list.execute({ page: 1, pageSize: 1 });
    expect(first).toMatchObject({ total: 2, totalPages: 2 });
    expect(first.items).toHaveLength(1);
    expect(await list.execute({ page: 5, pageSize: 1 })).toMatchObject({
      items: [],
      total: 2,
    });
    const none = await list.execute({ q: 'org_' });
    expect(none.total).toBe(0);
  });

  it('members are paged with org role, lock state and last login (AC5.2)', async () => {
    const { x } = await seed();
    const page = await members.execute(x, { page: 1, pageSize: 2 });
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({
      email: 'owner@x.dev',
      orgRole: 'owner',
      lastLoginAt: null,
    });
    const rest = await members.execute(x, { page: 2, pageSize: 2 });
    expect(rest.items[0]).toMatchObject({ email: 'hr2@x.dev', orgRole: 'hr' });
    expect(rest.items[0].disabledAt).not.toBeNull();
  });

  it('unknown organization answers 404', async () => {
    await expect(
      members.execute('00000000-0000-4000-8000-000000000000', {}),
    ).rejects.toMatchObject({ status: 404 });
  });
});
