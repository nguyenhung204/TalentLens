import { ForbiddenException } from '@nestjs/common';
import { CampaignRepository } from '../../src/database/repositories/campaign.repository';
import { HrCandidateQueryRepository } from '../../src/database/repositories/hr-candidate-query.repository';
import { HrMailQueryRepository } from '../../src/database/repositories/hr-mail-query.repository';
import { HrReportQueryRepository } from '../../src/database/repositories/hr-report-query.repository';
import { ReportQueryRepository } from '../../src/database/repositories/report-query.repository';
import { ListCampaignGroupsUseCase } from '../../src/hr-views/application/list-campaign-groups.use-case';
import { ListHrCandidatesUseCase } from '../../src/hr-views/application/list-hr-candidates.use-case';
import { ListHrMailUseCase } from '../../src/hr-views/application/list-hr-mail.use-case';
import { ListHrReportsUseCase } from '../../src/hr-views/application/list-hr-reports.use-case';
import { EMOJI_NAME, HrWorld, PERCENT_NAME, seedHrWorld } from './hr-seed';
import { count, createPgContext, PgContext, resetDatabase } from './setup';

/** `GET /reports` SQL before REPORT_READY_SQL was extracted (AC1.12 snapshot). */
const LEGACY_REPORTS_SQL = `SELECT s.id AS session_id, candidate.id AS candidate_id, candidate.full_name,
        candidate.email, campaign.id AS campaign_id, campaign.title AS campaign_title,
        s.completed_at, pip.status AS pip_status,
        COALESCE(pip.error_message, job.last_error) AS pip_error, 'ready' AS report_status,
        UPPER(integrity.integrity_tag) AS integrity_tag,
        integrity.final_trust_score::float8 AS final_trust_score,
        s.overall_score::float8 AS overall_score, decision.decision AS hr_decision,
        (s.transcript_corrected_at IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM evaluation_runs AS run
           WHERE run.session_id = s.id AND run.run_trigger = 're_evaluation'
             AND run.status = 'completed' AND run.started_at >= s.transcript_corrected_at
         )) AS needs_re_evaluation
 FROM interview_sessions AS s
 JOIN campaigns AS campaign ON campaign.id = s.campaign_id
 JOIN candidates AS candidate ON candidate.id = s.candidate_id
 JOIN organization_members AS membership ON membership.org_id = campaign.organization_id
 LEFT JOIN interview_pip_media AS pip ON pip.session_id = s.id
 LEFT JOIN rich_media_jobs AS job ON job.session_id = s.id
 LEFT JOIN integrity_reports AS integrity ON integrity.session_id = s.id
 LEFT JOIN LATERAL (
   SELECT d.decision FROM hr_decisions AS d WHERE d.session_id = s.id
   ORDER BY d.decided_at DESC, d.id LIMIT 1
 ) AS decision ON TRUE
 WHERE membership.user_id = $1 AND s.status = 'completed'
   AND (pip.status IN ('ready', 'failed') OR job.status = 'failed')
   AND ($4::text IS NULL OR ($4::text = 'NONE' AND integrity.integrity_tag IS NULL)
        OR UPPER(integrity.integrity_tag) = $4::text)
 ORDER BY s.completed_at DESC NULLS LAST, s.created_at DESC, s.id
 LIMIT $2 OFFSET $3`;

describe('/hr/* read model on real PostgreSQL', () => {
  let ctx: PgContext;
  let w: HrWorld;
  let candidates: ListHrCandidatesUseCase;
  let reports: ListHrReportsUseCase;
  let mail: ListHrMailUseCase;
  let groups: ListCampaignGroupsUseCase;

  const asA = { userId: '', organizationId: '' };
  const cand = (extra: Record<string, string | undefined> = {}) =>
    candidates.execute({ ...asA, ...extra });

  beforeAll(async () => {
    ctx = await createPgContext();
    await resetDatabase(ctx.db);
    w = await seedHrWorld(ctx.db);
    asA.userId = w.hrA;
    asA.organizationId = w.orgA;
    const campaignRepo = new CampaignRepository(ctx.db);
    const candidateRepo = new HrCandidateQueryRepository(ctx.db);
    const reportRepo = new HrReportQueryRepository(ctx.db);
    candidates = new ListHrCandidatesUseCase(campaignRepo, candidateRepo);
    reports = new ListHrReportsUseCase(campaignRepo, reportRepo);
    mail = new ListHrMailUseCase(
      campaignRepo,
      new HrMailQueryRepository(ctx.db),
    );
    groups = new ListCampaignGroupsUseCase(
      campaignRepo,
      candidateRepo,
      reportRepo,
    );
  }, 120_000);
  afterAll(async () => ctx.close());

  it('AC1.1/1.2 org total, page size and campaign total', async () => {
    const page = await cand({ page: '1', pageSize: '50' });
    expect(page.items).toHaveLength(50);
    expect(page).toMatchObject({ total: 1200, totalPages: 24 });
    const a1 = await cand({ campaignId: w.a1 });
    expect(a1.total).toBe(400);
    expect(a1.total).toBe(
      await count(ctx.db, 'campaign_candidates', 'campaign_id = $1', [w.a1]),
    );
  });

  it.each(['recent', 'name', 'fit'])(
    'AC1.3 walking 24 pages (sort=%s) yields 1,200 distinct rows',
    async (sort) => {
      const seen = new Set<string>();
      for (let p = 1; p <= 24; p += 1) {
        const page = await cand({ page: String(p), pageSize: '50', sort });
        page.items.forEach((row) => seen.add(row.campaign_candidate_id));
      }
      expect(seen.size).toBe(1200);
    },
    60_000,
  );

  it('AC1.4 past the end keeps total; pageSize clamps', async () => {
    const beyond = await cand({ page: '999', pageSize: '50' });
    expect(beyond.items).toEqual([]);
    expect(beyond.total).toBe(1200);
    expect((await cand({ pageSize: '1000' })).pageSize).toBe(100);
    expect((await cand({ pageSize: '0' })).items).toHaveLength(1);
  });

  it.each([
    [{ invite: 'none' }, 100],
    [{ invite: 'expiring' }, 15],
    [{ invite: 'expired' }, 20],
    [{ invite: 'revoked' }, 10],
    [{ invite: 'in_progress' }, 30],
    [{ invite: 'sendable', mailed: 'not_mailed' }, 100],
    [{ stage: 'invited' }, 300],
    [{ stage: 'started' }, 130],
    [{ stage: 'interviewed' }, 100],
    [{ stage: 'reported' }, 80],
    [{ fit: 'strong' }, 25],
    [{ fit: 'good' }, 25],
    [{ fit: 'low' }, 25],
    [{ fit: 'none' }, 300],
    [{ fit: 'good,strong' }, 50],
    [{ fit: 'bogus' }, 400],
  ])('AC1.5/1.11 A1 %j -> %d', async (filter, expected) => {
    expect((await cand({ campaignId: w.a1, ...filter })).total).toBe(expected);
  });

  it('candidate rows carry a band, never a raw score', async () => {
    const page = await cand({ campaignId: w.a1, fit: 'strong', pageSize: '1' });
    const row = page.items[0];
    expect(row.fit_band).toBe('strong');
    expect(row).not.toHaveProperty('overall_score');
    expect(row.invite_state).toBe('completed');
    const none = await cand({
      campaignId: w.a1,
      invite: 'none',
      pageSize: '1',
    });
    expect(none.items[0]).toMatchObject({
      invite_state: 'none',
      fit_band: null,
      report_ready: false,
    });
  });

  it('AC1.6 reports of A1, undecided, band instead of score', async () => {
    const all = await reports.execute({ ...asA, campaignId: w.a1 });
    expect(all.total).toBe(80);
    expect(all.items[0]).not.toHaveProperty('overall_score');
    expect(all.items[0]).toHaveProperty('fit_band');
    expect(
      (await reports.execute({ ...asA, campaignId: w.a1, decision: 'none' }))
        .total,
    ).toBe(50);
  });

  it('AC1.7 mail problems vs FAILED', async () => {
    expect(
      (await mail.execute({ ...asA, campaignId: w.a1, status: 'problem' }))
        .total,
    ).toBe(10);
    expect(
      (await mail.execute({ ...asA, campaignId: w.a1, status: 'FAILED' }))
        .total,
    ).toBe(12);
    const page = await mail.execute({ ...asA, pageSize: '1' });
    expect(page.items[0]).not.toHaveProperty('body');
    expect(page.items[0]).not.toHaveProperty('html_body');
  });

  it('AC1.8 isolation: non-member 403, foreign campaign is empty, no org B rows', async () => {
    const asB = { userId: w.hrB, organizationId: w.orgA };
    const denied = new ForbiddenException('Organization access denied');
    await expect(candidates.execute(asB)).rejects.toThrow(denied);
    await expect(reports.execute(asB)).rejects.toThrow(denied);
    await expect(mail.execute(asB)).rejects.toThrow(denied);
    await expect(
      groups.execute({ ...asB, scope: 'candidates' }),
    ).rejects.toThrow(denied);

    expect((await cand({ campaignId: w.campaignB })).total).toBe(0);
    expect(
      (await reports.execute({ ...asA, campaignId: w.campaignB })).total,
    ).toBe(0);
    expect(
      (await mail.execute({ ...asA, campaignId: w.campaignB })).total,
    ).toBe(0);

    const allCand = await cand({ pageSize: '100', invite: 'expiring' });
    expect(allCand.items.every((r) => r.campaign_id !== w.campaignB)).toBe(
      true,
    );
    const allReports = await reports.execute({ ...asA, pageSize: '100' });
    expect(allReports.total).toBe(80);
    const allMail = await mail.execute({ ...asA, pageSize: '100' });
    expect(allMail.items.every((r) => r.organization_id === w.orgA)).toBe(true);
    const g = await groups.execute({ ...asA, scope: 'reports' });
    expect(g.items.map((x) => x.campaign_id)).not.toContain(w.campaignB);
  });

  it('AC1.9 search: % is literal, emoji works', async () => {
    const pct = await cand({ q: '%' });
    expect(pct.total).toBe(1);
    expect(pct.items[0].full_name).toBe(PERCENT_NAME);
    const emoji = await cand({ q: '🙂' });
    expect(emoji.total).toBe(1);
    expect(emoji.items[0].full_name).toBe(EMOJI_NAME);
    expect((await cand({ q: '_' })).total).toBe(0);
  });

  it('AC1.10 campaign groups match list totals', async () => {
    const expiring = await groups.execute({
      ...asA,
      scope: 'candidates',
      invite: 'expiring',
    });
    expect(expiring.total).toBe(1);
    expect(expiring.items[0]).toMatchObject({
      campaign_id: w.a1,
      matching: 15,
      total: 400,
    });

    const reportGroups = await groups.execute({ ...asA, scope: 'reports' });
    const withReports = await ctx.db.query<{ n: number }>(
      `SELECT COUNT(DISTINCT s.campaign_id)::int AS n FROM interview_sessions s
       JOIN campaigns c ON c.id = s.campaign_id
       JOIN interview_pip_media pip ON pip.session_id = s.id
       WHERE c.organization_id = $1 AND s.status = 'completed' AND pip.status IN ('ready','failed')`,
      [w.orgA],
    );
    expect(reportGroups.total).toBe(withReports.rows[0].n);

    const all = await groups.execute({
      ...asA,
      scope: 'candidates',
      pageSize: '50',
    });
    expect(all.total).toBe(30);
    expect(all.items.reduce((sum, x) => sum + x.matching, 0)).toBe(1200);
    const published = all.items
      .slice(0, 25)
      .every((x) => x.status === 'published');
    expect(published).toBe(true);
  });

  it('AC1.12 legacy GET /reports rows and order are unchanged', async () => {
    const legacy = await ctx.db.query(LEGACY_REPORTS_SQL, [
      w.hrA,
      500,
      0,
      null,
    ]);
    const current = await new ReportQueryRepository(ctx.db).listForMember(
      w.hrA,
      500,
      0,
      null,
    );
    expect(current).toEqual(legacy.rows);
    expect(current.length).toBe(80);
  });

  it('AC1.13 page 1 of every list within 1,500 ms (best of 3)', async () => {
    const calls: Array<() => Promise<unknown>> = [
      () => cand(),
      () => cand({ sort: 'fit', fit: 'good,strong' }),
      () => reports.execute(asA),
      () => mail.execute(asA),
      () => groups.execute({ ...asA, scope: 'candidates' }),
      () => groups.execute({ ...asA, scope: 'reports' }),
    ];
    for (const call of calls) {
      let best = Infinity;
      for (let i = 0; i < 3; i += 1) {
        const started = Date.now();
        await call();
        best = Math.min(best, Date.now() - started);
      }
      expect(best).toBeLessThanOrEqual(1500);
    }
  });
});
