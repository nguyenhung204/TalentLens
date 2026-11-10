import { CampaignRepository } from '../../src/database/repositories/campaign.repository';
import { HrCandidateQueryRepository } from '../../src/database/repositories/hr-candidate-query.repository';
import { HrMailQueryRepository } from '../../src/database/repositories/hr-mail-query.repository';
import { HrReportQueryRepository } from '../../src/database/repositories/hr-report-query.repository';
import { HrStatsRepository } from '../../src/database/repositories/hr-stats.repository';
import { GetHrStatsUseCase } from '../../src/hr-views/application/get-hr-stats.use-case';
import { ListCampaignGroupsUseCase } from '../../src/hr-views/application/list-campaign-groups.use-case';
import { ListHrCandidatesUseCase } from '../../src/hr-views/application/list-hr-candidates.use-case';
import { ListHrMailUseCase } from '../../src/hr-views/application/list-hr-mail.use-case';
import { ListHrReportsUseCase } from '../../src/hr-views/application/list-hr-reports.use-case';
import { HrWorld, seedHrWorld } from './hr-seed';
import { createPgContext, PgContext, resetDatabase } from './setup';

/**
 * Tester additions (job 004, round 1): paging walks of reports and mail (I4),
 * I1 on /hr/stats and groups, AC1.10 group sums under a filter, AC2.4 open
 * campaigns only. Same seed as hr-views.pg-spec.
 */
describe('/hr/* adversarial cases on real PostgreSQL', () => {
  let ctx: PgContext;
  let w: HrWorld;
  let candidates: ListHrCandidatesUseCase;
  let reports: ListHrReportsUseCase;
  let mail: ListHrMailUseCase;
  let groups: ListCampaignGroupsUseCase;
  let stats: GetHrStatsUseCase;
  const asA = { userId: '', organizationId: '' };

  beforeAll(async () => {
    ctx = await createPgContext();
    await resetDatabase(ctx.db);
    w = await seedHrWorld(ctx.db);
    asA.userId = w.hrA;
    asA.organizationId = w.orgA;
    const campaignRepo = new CampaignRepository(ctx.db);
    const candidateRepo = new HrCandidateQueryRepository(ctx.db);
    const reportRepo = new HrReportQueryRepository(ctx.db);
    const mailRepo = new HrMailQueryRepository(ctx.db);
    candidates = new ListHrCandidatesUseCase(campaignRepo, candidateRepo);
    reports = new ListHrReportsUseCase(campaignRepo, reportRepo);
    mail = new ListHrMailUseCase(campaignRepo, mailRepo);
    groups = new ListCampaignGroupsUseCase(
      campaignRepo,
      candidateRepo,
      reportRepo,
    );
    stats = new GetHrStatsUseCase(
      campaignRepo,
      candidateRepo,
      reportRepo,
      mailRepo,
      new HrStatsRepository(ctx.db),
    );
  }, 120_000);
  afterAll(async () => ctx.close());

  it.each(['recent', 'fit', 'name'])(
    'I4 walking /hr/reports (sort=%s, pageSize 7) yields every row once',
    async (sort) => {
      const first = await reports.execute({ ...asA, sort, pageSize: '7' });
      const seen = new Set<string>();
      for (let p = 1; p <= first.totalPages; p += 1) {
        const page = await reports.execute({
          ...asA,
          sort,
          pageSize: '7',
          page: String(p),
        });
        page.items.forEach((row) => seen.add(row.session_id));
      }
      expect(first.total).toBe(80);
      expect(seen.size).toBe(first.total);
    },
  );

  it('I4 walking /hr/mail (pageSize 9) yields every row once, all org A', async () => {
    const first = await mail.execute({ ...asA, pageSize: '9' });
    const seen = new Set<string>();
    for (let p = 1; p <= first.totalPages; p += 1) {
      const page = await mail.execute({
        ...asA,
        pageSize: '9',
        page: String(p),
      });
      page.items.forEach((row) => {
        expect(row.organization_id).toBe(w.orgA);
        seen.add(row.id);
      });
    }
    expect(first.total).toBeGreaterThan(0);
    expect(seen.size).toBe(first.total);
  });

  it('I1 /hr/stats with a campaign of org B returns zeros, no org B data', async () => {
    const s = await stats.execute({ ...asA, campaignId: w.campaignB });
    expect(s.funnel).toEqual({
      candidates: 0,
      invited: 0,
      started: 0,
      interviewed: 0,
      reported: 0,
    });
    expect(s.todo).toMatchObject({
      invites_expiring_48h: 0,
      mail_problems: 0,
      reports_undecided: 0,
      cv_import_attention: 0,
    });
    expect(s.campaigns).toEqual([]);
    expect(s.trend.every((d) => d.completed === 0)).toBe(true);
  });

  it('I1 no candidate row of org A belongs to another organization', async () => {
    const ids = new Set<string>();
    for (let p = 1; p <= 12; p += 1) {
      const page = await candidates.execute({
        ...asA,
        pageSize: '100',
        page: String(p),
      });
      page.items.forEach((row) => ids.add(row.candidate_id));
    }
    expect(ids.size).toBe(1200);
    const foreign = await ctx.db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM candidates
       WHERE id = ANY($1::uuid[]) AND organization_id <> $2`,
      [[...ids], w.orgA],
    );
    expect(foreign.rows[0].n).toBe(0);
    const g = await groups.execute({
      ...asA,
      scope: 'candidates',
      pageSize: '50',
    });
    expect(g.items.map((x) => x.campaign_id)).not.toContain(w.campaignB);
  });

  it.each<Record<string, string>>([
    { fit: 'good,strong' },
    { stage: 'reported' },
    { invite: 'sendable', mailed: 'not_mailed' },
    { invite: 'expired' },
  ])(
    'AC1.10 sum of group matching = /hr/candidates total for %j',
    async (filter) => {
      const g = await groups.execute({
        ...asA,
        scope: 'candidates',
        pageSize: '50',
        ...filter,
      });
      const list = await candidates.execute({ ...asA, ...filter });
      expect(g.items.reduce((sum, x) => sum + x.matching, 0)).toBe(list.total);
    },
  );

  it('AC1.10 reports groups with decision=none sum to the /hr/reports total', async () => {
    const g = await groups.execute({
      ...asA,
      scope: 'reports',
      decision: 'none',
      pageSize: '50',
    });
    const list = await reports.execute({ ...asA, decision: 'none' });
    expect(list.total).toBe(50);
    expect(g.items.reduce((sum, x) => sum + x.matching, 0)).toBe(list.total);
  });

  it('AC2.4 every dashboard campaign is published and not expired', async () => {
    const s = await stats.execute(asA);
    expect(s.campaigns.length).toBeGreaterThan(0);
    const rows = await ctx.db.query<{ ok: boolean }>(
      `SELECT (status = 'published' AND (expires_at IS NULL OR expires_at > NOW())) AS ok
       FROM campaigns WHERE id = ANY($1::uuid[])`,
      [s.campaigns.map((c) => c.campaign_id)],
    );
    expect(rows.rows).toHaveLength(s.campaigns.length);
    expect(rows.rows.every((r) => r.ok)).toBe(true);
  });

  it('AC1.4 pageSize=0 reports pageSize 1 and a matching totalPages', async () => {
    const page = await candidates.execute({ ...asA, pageSize: '0' });
    expect(page).toMatchObject({ pageSize: 1, total: 1200, totalPages: 1200 });
  });
});
