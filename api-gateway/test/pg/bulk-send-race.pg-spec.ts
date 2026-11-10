import { BulkAudienceRepository } from '../../src/database/repositories/bulk-audience.repository';
import { CampaignRepository } from '../../src/database/repositories/campaign.repository';
import { MailAuthoringRepository } from '../../src/database/repositories/mail-authoring.repository';
import { MailRepository } from '../../src/database/repositories/mail.repository';
import { BulkSendByFilterUseCase } from '../../src/mail/application/bulk-send-by-filter.use-case';
import { BulkSendInvitationEmailsUseCase } from '../../src/mail/application/bulk-send-invitation-emails.use-case';
import { InvitationComposer } from '../../src/mail/application/invitation-composer';
import { createPgContext, Fixtures, PgContext, resetDatabase } from './setup';

const RECIPIENTS = 5;
const THREE_DAYS = 3 * 24 * 3600;

/**
 * Two overlapping by-filter sends of the same `not_mailed` audience with
 * different content (so the idempotency keys differ): the FOR UPDATE lock +
 * scope re-check must still mail each invite once.
 */
describe('by-filter concurrency on real PostgreSQL', () => {
  let ctx: PgContext;
  let audienceRepo: BulkAudienceRepository;
  let byFilter: BulkSendByFilterUseCase;
  let cmd: {
    actorUserId: string;
    organizationId: string;
    campaignId: string;
    mailed: string;
    expectedCount: number;
  };
  const inviteIds: string[] = [];
  let fx: Fixtures;
  let world: { hrId: string; org: string; campaign: string };

  beforeAll(async () => {
    ctx = await createPgContext();
    await resetDatabase(ctx.db);
    fx = new Fixtures(ctx.db);
    const hr = await fx.user('hr-race@seed.test', ['recruiter']);
    const org = await fx.org(hr.id);
    const campaign = await fx.campaign(org, hr.id, null);
    world = { hrId: hr.id, org, campaign };
    for (let i = 0; i < RECIPIENTS; i += 1) {
      const cand = await fx.candidate(org, `race-${i}@seed.test`);
      await fx.campaignCandidate(campaign, cand);
      inviteIds.push(
        await fx.invite(campaign, cand, `race-tok-${i}`, THREE_DAYS),
      );
    }
    audienceRepo = new BulkAudienceRepository(ctx.db);
    const legacy = new BulkSendInvitationEmailsUseCase(
      ctx.tx,
      new MailAuthoringRepository(ctx.db),
      new InvitationComposer(ctx.tx, new MailRepository(ctx.db), ctx.config),
      { enqueue: jest.fn().mockResolvedValue('job') },
      audienceRepo,
    );
    byFilter = new BulkSendByFilterUseCase(
      new CampaignRepository(ctx.db),
      audienceRepo,
      legacy,
    );
    cmd = {
      actorUserId: hr.id,
      organizationId: org,
      campaignId: campaign,
      mailed: 'not_mailed',
      expectedCount: RECIPIENTS,
    };
  }, 120_000);
  afterAll(async () => ctx.close());

  it('overlapping not_mailed sends with different content mail each invite once', async () => {
    const [a, b] = await Promise.all([
      byFilter.execute({ ...cmd, subject: 'First wording' }),
      byFilter.execute({ ...cmd, subject: 'Second wording' }),
    ]);
    expect(a.succeeded + b.succeeded).toBe(RECIPIENTS);
    const perInvite = await ctx.db.query<{ invite_id: string; n: number }>(
      `SELECT invite_id, COUNT(*)::int AS n FROM email_deliveries
       WHERE invite_id = ANY($1::uuid[]) GROUP BY invite_id`,
      [inviteIds],
    );
    expect(perInvite.rows).toHaveLength(RECIPIENTS);
    expect(perInvite.rows.every((r) => r.n === 1)).toBe(true);
  });

  it('the in-transaction re-check follows the scope', async () => {
    const [mailedId] = inviteIds;
    const check = (scope: 'not_mailed' | 'mailed' | 'all') =>
      ctx.tx.execute((client) =>
        audienceRepo.isSendable(client, mailedId, new Date(), scope),
      );
    expect(await check('not_mailed')).toBe(false);
    expect(await check('mailed')).toBe(true);
    expect(await check('all')).toBe(true);
  });

  /** Polls pg_stat_activity until `pid` waits on a lock (max 5 s). */
  async function waitUntilBlocked(pid: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const r = await ctx.db.query<{ wait_event_type: string | null }>(
        `SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1`,
        [pid],
      );
      if (r.rows[0]?.wait_event_type === 'Lock') return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`pid ${pid} never waited on a lock within 5 s`);
  }

  it('tx B waits on the FOR UPDATE lock of tx A, then sees its delivery (job 006, AC2.5)', async () => {
    const cand = await fx.candidate(world.org, 'race-lock@seed.test');
    await fx.campaignCandidate(world.campaign, cand);
    const inviteId = await fx.invite(
      world.campaign,
      cand,
      'race-lock-tok',
      THREE_DAYS,
    );
    const mail = new MailRepository(ctx.db);
    const now = new Date();
    const a = await ctx.db.getClient();
    const b = await ctx.db.getClient();
    try {
      const pidB = (
        await b.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await a.query('BEGIN');
      expect(
        await audienceRepo.isSendable(a, inviteId, now, 'not_mailed'),
      ).toBe(true);
      await mail.upsertDelivery(a, {
        organizationId: world.org,
        inviteId,
        campaignId: world.campaign,
        candidateId: cand,
        createdBy: world.hrId,
        recipient: 'race-lock@seed.test',
        sender: 'hr-race@seed.test',
        subject: 'A',
        body: 'A',
        idempotencyKey: `race-lock-${inviteId}`,
        status: 'QUEUED',
      });

      await b.query('BEGIN');
      const pendingB = audienceRepo.isSendable(b, inviteId, now, 'not_mailed');
      await waitUntilBlocked(pidB);

      await a.query('COMMIT');
      expect(await pendingB).toBe(false);
      await b.query('COMMIT');
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
      a.release();
      b.release();
    }
    const n = await ctx.db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM email_deliveries WHERE invite_id = $1`,
      [inviteId],
    );
    expect(n.rows[0].n).toBe(1);
  });
});
