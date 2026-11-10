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

  beforeAll(async () => {
    ctx = await createPgContext();
    await resetDatabase(ctx.db);
    const fx = new Fixtures(ctx.db);
    const hr = await fx.user('hr-race@seed.test', ['recruiter']);
    const org = await fx.org(hr.id);
    const campaign = await fx.campaign(org, hr.id, null);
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
});
