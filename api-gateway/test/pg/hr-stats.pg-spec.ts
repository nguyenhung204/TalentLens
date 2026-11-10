import { ForbiddenException } from '@nestjs/common';
import { CampaignRepository } from '../../src/database/repositories/campaign.repository';
import { HrCandidateQueryRepository } from '../../src/database/repositories/hr-candidate-query.repository';
import { HrMailQueryRepository } from '../../src/database/repositories/hr-mail-query.repository';
import { HrReportQueryRepository } from '../../src/database/repositories/hr-report-query.repository';
import { HrStatsRepository } from '../../src/database/repositories/hr-stats.repository';
import { GetHrStatsUseCase } from '../../src/hr-views/application/get-hr-stats.use-case';
import { ListHrCandidatesUseCase } from '../../src/hr-views/application/list-hr-candidates.use-case';
import { ListHrMailUseCase } from '../../src/hr-views/application/list-hr-mail.use-case';
import { ListHrReportsUseCase } from '../../src/hr-views/application/list-hr-reports.use-case';
import { localDate } from '../../src/hr-views/domain/daily-series';
import { HrWorld, localLateEvening, seedHrWorld } from './hr-seed';
import { createPgContext, Fixtures, PgContext, resetDatabase } from './setup';

/** GET /hr/stats (spec §6.2) on the shared HR seed. */
describe('/hr/stats on real PostgreSQL', () => {
  let ctx: PgContext;
  let w: HrWorld;
  let stats: GetHrStatsUseCase;
  let candidates: ListHrCandidatesUseCase;
  let reports: ListHrReportsUseCase;
  let mail: ListHrMailUseCase;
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
    stats = new GetHrStatsUseCase(
      campaignRepo,
      candidateRepo,
      reportRepo,
      mailRepo,
      new HrStatsRepository(ctx.db),
    );
    candidates = new ListHrCandidatesUseCase(campaignRepo, candidateRepo);
    reports = new ListHrReportsUseCase(campaignRepo, reportRepo);
    mail = new ListHrMailUseCase(campaignRepo, mailRepo);
  }, 120_000);
  afterAll(async () => ctx.close());

  it('AC2.1 funnel and to-do of A1', async () => {
    const s = await stats.execute({ ...asA, campaignId: w.a1 });
    expect(s.funnel).toEqual({
      candidates: 400,
      invited: 300,
      started: 130,
      interviewed: 100,
      reported: 80,
    });
    expect(s.todo).toMatchObject({
      invites_expiring_48h: 15,
      mail_problems: 10,
      reports_undecided: 50,
      cv_import_attention: 7,
    });
    expect(s.todo.cv_import_by_campaign).toEqual([
      { campaign_id: w.a1, title: 'A01', count: 7 },
    ]);
  });

  it.each([true, false])(
    'AC2.2 every funnel/to-do number equals its list total (campaign=%p)',
    async (withCampaign) => {
      const campaignId = withCampaign ? w.a1 : undefined;
      const s = await stats.execute({ ...asA, campaignId });
      const total = async (extra: Record<string, string>) =>
        (await candidates.execute({ ...asA, campaignId, ...extra })).total;
      expect(s.funnel.candidates).toBe(await total({}));
      for (const stage of [
        'invited',
        'started',
        'interviewed',
        'reported',
      ] as const) {
        expect(s.funnel[stage]).toBe(await total({ stage }));
      }
      expect(s.todo.invites_expiring_48h).toBe(
        await total({ invite: 'expiring' }),
      );
      expect(s.todo.reports_undecided).toBe(
        (await reports.execute({ ...asA, campaignId, decision: 'none' })).total,
      );
      expect(s.todo.mail_problems).toBe(
        (await mail.execute({ ...asA, campaignId, status: 'problem' })).total,
      );
    },
  );

  it('AC2.3 trend: 14 days ending today (+07), late-evening sessions on the local day', async () => {
    const s = await stats.execute(asA);
    expect(s.trend).toHaveLength(14);
    expect(s.trend[13].date).toBe(localDate(new Date(), 'Asia/Ho_Chi_Minh'));
    const day = localDate(localLateEvening(w.now, 2), 'Asia/Ho_Chi_Minh');
    expect(s.trend.find((d) => d.date === day)?.completed).toBe(3);
    expect(s.trend.reduce((sum, d) => sum + d.completed, 0)).toBe(3);

    const bogus = await stats.execute({ ...asA, tz: 'Bogus/Zone' });
    expect(bogus.timezone).toBe('Asia/Ho_Chi_Minh');
  });

  it('AC2.4 open campaigns: published + not expired, at most 6, A1 bands', async () => {
    const s = await stats.execute(asA);
    expect(s.open_campaigns).toBe(25);
    expect(s.campaigns.length).toBeLessThanOrEqual(6);
    expect(s.campaigns[0].campaign_id).toBe(w.a1);
    expect(s.campaigns[0]).toMatchObject({
      candidates: 400,
      invited: 300,
      interviewed: 100,
      reported: 80,
      fit: { low: 25, partial: 25, good: 25, strong: 25 },
    });
    const closed = w.campaignsA[26];
    const one = await stats.execute({ ...asA, campaignId: closed });
    expect(one.campaigns.map((c) => c.campaign_id)).toEqual([closed]);
  });

  it('isolation: user B on org A -> 403', async () => {
    await expect(
      stats.execute({ userId: w.hrB, organizationId: w.orgA }),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
  });

  it('isolation: a campaign of org B passed to the stats of org A -> all zeros (job 006, AC2.6)', async () => {
    const s = await stats.execute({ ...asA, campaignId: w.campaignB });
    expect(s.funnel).toEqual({
      candidates: 0,
      invited: 0,
      started: 0,
      interviewed: 0,
      reported: 0,
    });
    expect(s.todo).toEqual({
      invites_expiring_48h: 0,
      mail_problems: 0,
      reports_undecided: 0,
      cv_import_attention: 0,
      cv_import_by_campaign: [],
    });
    expect(s.campaigns.map((c) => c.campaign_id)).not.toContain(w.campaignB);
    expect(s.trend).toHaveLength(14);
    expect(s.trend.every((d) => d.completed === 0)).toBe(true);
  });

  it('AC2.5 empty organization -> zeros', async () => {
    const hr = await new Fixtures(ctx.db).user('hr-empty@seed.test', [
      'recruiter',
    ]);
    const created = await ctx.db.query<{ id: string }>(
      `INSERT INTO organizations (name, slug) VALUES ('Empty', 'empty-org') RETURNING id`,
    );
    const org = created.rows[0].id;
    await ctx.db.query(
      `INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [org, hr.id],
    );
    const s = await stats.execute({ userId: hr.id, organizationId: org });
    expect(s.funnel).toEqual({
      candidates: 0,
      invited: 0,
      started: 0,
      interviewed: 0,
      reported: 0,
    });
    expect(s.todo).toEqual({
      invites_expiring_48h: 0,
      mail_problems: 0,
      reports_undecided: 0,
      cv_import_attention: 0,
      cv_import_by_campaign: [],
    });
    expect(s.open_campaigns).toBe(0);
    expect(s.campaigns).toEqual([]);
    expect(s.trend).toHaveLength(14);
    expect(s.trend.every((d) => d.completed === 0)).toBe(true);
  });
});
