import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { BulkAudienceRepository } from '../../src/database/repositories/bulk-audience.repository';
import { CampaignRepository } from '../../src/database/repositories/campaign.repository';
import { HrCandidateQueryRepository } from '../../src/database/repositories/hr-candidate-query.repository';
import { MailAuthoringRepository } from '../../src/database/repositories/mail-authoring.repository';
import { MailRepository } from '../../src/database/repositories/mail.repository';
import { ListHrCandidatesUseCase } from '../../src/hr-views/application/list-hr-candidates.use-case';
import { BulkSendByFilterUseCase } from '../../src/mail/application/bulk-send-by-filter.use-case';
import { BulkSendInvitationEmailsUseCase } from '../../src/mail/application/bulk-send-invitation-emails.use-case';
import { InvitationComposer } from '../../src/mail/application/invitation-composer';
import { ResolveBulkAudienceUseCase } from '../../src/mail/application/resolve-bulk-audience.use-case';
import { HrWorld, seedHrWorld } from './hr-seed';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

/** Campaign-wide invitation mail (spec §6.3) on the shared HR seed. */
describe('bulk audience / by-filter on real PostgreSQL', () => {
  let ctx: PgContext;
  let w: HrWorld;
  let audience: ResolveBulkAudienceUseCase;
  let byFilter: BulkSendByFilterUseCase;
  let legacy: BulkSendInvitationEmailsUseCase;
  let candidates: ListHrCandidatesUseCase;
  const base = () => ({
    actorUserId: w.hrA,
    organizationId: w.orgA,
    campaignId: w.a1,
  });
  const deliveries = (orgId: string) =>
    count(ctx.db, 'email_deliveries', 'organization_id = $1', [orgId]);

  function wire(): void {
    const campaigns = new CampaignRepository(ctx.db);
    const audienceRepo = new BulkAudienceRepository(ctx.db);
    legacy = new BulkSendInvitationEmailsUseCase(
      ctx.tx,
      new MailAuthoringRepository(ctx.db),
      new InvitationComposer(ctx.tx, new MailRepository(ctx.db), ctx.config),
      { enqueue: jest.fn().mockResolvedValue('job') },
      audienceRepo,
    );
    audience = new ResolveBulkAudienceUseCase(campaigns, audienceRepo);
    byFilter = new BulkSendByFilterUseCase(campaigns, audienceRepo, legacy);
    candidates = new ListHrCandidatesUseCase(
      campaigns,
      new HrCandidateQueryRepository(ctx.db),
    );
  }

  beforeAll(async () => {
    ctx = await createPgContext();
    await resetDatabase(ctx.db);
    w = await seedHrWorld(ctx.db);
    wire();
  }, 120_000);
  afterAll(async () => ctx.close());

  it('AC3.1 audience of A1 by scope, with skipped reasons and a sample', async () => {
    const notMailed = await audience.execute(base());
    expect(notMailed.eligible).toBe(100);
    expect(notMailed.max).toBe(500);
    expect(notMailed.skipped).toEqual({
      no_invite: 100,
      not_pending: 130,
      expired: 20,
      revoked: 10,
      already_mailed: 40,
      missing_email: 0,
      campaign_closed: 0,
    });
    expect(notMailed.sample.length).toBeLessThanOrEqual(5);
    expect(notMailed.sample.length).toBeGreaterThan(0);
    expect(
      (await audience.execute({ ...base(), mailed: 'mailed' })).eligible,
    ).toBe(40);
    expect(
      (await audience.execute({ ...base(), mailed: 'expiring' })).eligible,
    ).toBe(15);
  });

  it('I3 eligible equals the /hr/candidates sendable list total', async () => {
    for (const mailed of ['not_mailed', 'mailed', 'expiring', 'all']) {
      const preview = await audience.execute({ ...base(), mailed });
      const list = await candidates.execute({
        userId: w.hrA,
        organizationId: w.orgA,
        campaignId: w.a1,
        invite: 'sendable',
        mailed,
      });
      expect(preview.eligible).toBe(list.total);
    }
  });

  it('AC3.6 foreign campaign -> 404, non-member -> 403', async () => {
    await expect(
      audience.execute({ ...base(), campaignId: w.campaignB }),
    ).rejects.toThrow(new NotFoundException('Campaign not found'));
    await expect(
      byFilter.execute({
        ...base(),
        campaignId: w.campaignB,
        expectedCount: 1,
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      audience.execute({ ...base(), actorUserId: w.hrB }),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
  });

  it('AC3.3 audience grew after the preview -> 409, nothing sent', async () => {
    const before = await deliveries(w.orgA);
    const extra = await ctx.db.query<{ id: string }>(
      `INSERT INTO candidates (organization_id, email, full_name)
       VALUES ($1, 'late@seed.test', 'Late Joiner') RETURNING id`,
      [w.orgA],
    );
    const candidateId = extra.rows[0].id;
    await ctx.db.query(
      `INSERT INTO campaign_candidates (campaign_id, candidate_id) VALUES ($1, $2)`,
      [w.a1, candidateId],
    );
    await ctx.db.query(
      `INSERT INTO invites (campaign_id, candidate_id, token, expires_at)
       VALUES ($1, $2, 'late-tok', NOW() + INTERVAL '3 days')`,
      [w.a1, candidateId],
    );
    await expect(
      byFilter.execute({ ...base(), expectedCount: 100 }),
    ).rejects.toThrow(new ConflictException('Audience changed'));
    expect(await deliveries(w.orgA)).toBe(before);
    await ctx.db.query(`DELETE FROM candidates WHERE id = $1`, [candidateId]);
  });

  it('AC3.2 by-filter sends exactly the confirmed audience once', async () => {
    const before = await deliveries(w.orgA);
    const beforeB = await deliveries(w.orgB);
    const first = await byFilter.execute({ ...base(), expectedCount: 100 });
    expect(first).toMatchObject({
      succeeded: 100,
      failed: 0,
      skipped_stale: 0,
    });
    expect(await deliveries(w.orgA)).toBe(before + 100);
    expect(await deliveries(w.orgB)).toBe(beforeB);

    const again = await byFilter.execute({ ...base(), expectedCount: 100 });
    expect(again).toMatchObject({ succeeded: 0, skipped_stale: 100 });
    expect(await deliveries(w.orgA)).toBe(before + 100);
  });

  it('AC3.5 legacy bulk-send with organization_id: foreign invite fails, own invite queues', async () => {
    // hrA also joins org B: membership alone must not let org A's request mail org B.
    await ctx.db.query(
      `INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, 'hr')`,
      [w.orgB, w.hrA],
    );
    const ids = await ctx.db.query<{ id: string; token: string }>(
      `SELECT id, token FROM invites WHERE token IN ('a01-tok-150', 'b01-tok-3') ORDER BY token`,
    );
    const [own, foreign] = ids.rows;
    const beforeB = await deliveries(w.orgB);
    const result = await legacy.execute({
      actorUserId: w.hrA,
      inviteIds: [own.id, foreign.id],
      organizationId: w.orgA,
    });
    expect(result.details[0]).toMatchObject({
      invite_id: own.id,
      status: 'QUEUED',
    });
    expect(result.details[1]).toEqual({
      invite_id: foreign.id,
      status: 'FAILED',
      error: 'Invite not found or access denied',
    });
    expect(await deliveries(w.orgB)).toBe(beforeB);
  });

  it('same count, different people after the preview: old hash -> 409, new hash sends the new set (job 006, AC2.4)', async () => {
    const addPending = async (tag: string): Promise<string> => {
      const cand = await ctx.db.query<{ id: string }>(
        `INSERT INTO candidates (organization_id, email, full_name)
         VALUES ($1, $2, $3) RETURNING id`,
        [w.orgA, `${tag}@seed.test`, tag],
      );
      await ctx.db.query(
        `INSERT INTO campaign_candidates (campaign_id, candidate_id) VALUES ($1, $2)`,
        [w.a1, cand.rows[0].id],
      );
      const inv = await ctx.db.query<{ id: string }>(
        `INSERT INTO invites (campaign_id, candidate_id, token, expires_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '3 days') RETURNING id`,
        [w.a1, cand.rows[0].id, `${tag}-tok`],
      );
      return inv.rows[0].id;
    };
    // Earlier tests mailed the whole not_mailed audience: start from two.
    const keep = await addPending('hash-keep');
    const dropped = await addPending('hash-drop');
    const preview = await audience.execute(base());
    expect(preview.eligible).toBe(2);
    expect(preview.audience_hash).toMatch(/^[0-9a-f]{64}$/);

    await ctx.db.query(`UPDATE invites SET status = 'REVOKED' WHERE id = $1`, [
      dropped,
    ]);
    const added = await addPending('hash-new');
    const before = await deliveries(w.orgA);

    await expect(
      byFilter.execute({
        ...base(),
        expectedCount: 2,
        expectedHash: preview.audience_hash!,
      }),
    ).rejects.toThrow(new ConflictException('Audience changed'));
    expect(await deliveries(w.orgA)).toBe(before);

    const fresh = await audience.execute(base());
    expect(fresh.eligible).toBe(2);
    expect(fresh.audience_hash).not.toBe(preview.audience_hash);
    const sent = await byFilter.execute({
      ...base(),
      expectedCount: 2,
      expectedHash: fresh.audience_hash!,
    });
    expect(sent).toMatchObject({ succeeded: 2, failed: 0, skipped_stale: 0 });
    const mailed = await ctx.db.query<{ invite_id: string }>(
      `SELECT invite_id FROM email_deliveries
        WHERE invite_id = ANY($1::uuid[]) ORDER BY invite_id`,
      [[keep, dropped, added]],
    );
    expect(mailed.rows.map((r) => r.invite_id).sort()).toEqual(
      [keep, added].sort(),
    );
  });

  it('AC3.4 audience above 500 -> 400 Audience exceeds 500 recipients', async () => {
    await resetDatabase(ctx.db);
    const fx = new Fixtures(ctx.db);
    const hr = await fx.user('hr-big@seed.test', ['recruiter']);
    const org = await fx.org(hr.id);
    const campaign = await fx.campaign(org, hr.id, null);
    await ctx.db.query(
      `WITH cand AS (
         INSERT INTO candidates (organization_id, email, full_name)
         SELECT $1, 'big-' || i || '@seed.test', 'Big ' || i FROM generate_series(1, 501) AS i
         RETURNING id
       ), cc AS (
         INSERT INTO campaign_candidates (campaign_id, candidate_id)
         SELECT $2, id FROM cand RETURNING candidate_id
       )
       INSERT INTO invites (campaign_id, candidate_id, token, expires_at)
       SELECT $2, candidate_id, 'big-' || candidate_id, NOW() + INTERVAL '3 days' FROM cc`,
      [org, campaign],
    );
    const cmd = {
      actorUserId: hr.id,
      organizationId: org,
      campaignId: campaign,
    };
    expect((await audience.execute(cmd)).eligible).toBe(501);
    await expect(
      byFilter.execute({ ...cmd, expectedCount: 500 }),
    ).rejects.toThrow(
      new BadRequestException('Audience exceeds 500 recipients'),
    );
    expect(await count(ctx.db, 'email_deliveries')).toBe(0);
  });
});
