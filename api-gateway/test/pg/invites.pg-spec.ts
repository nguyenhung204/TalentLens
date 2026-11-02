import {
  ForbiddenException,
  GoneException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '../../src/auth/jwt.service';
import { ConsentRepository } from '../../src/database/repositories/consent.repository';
import { InviteRepository } from '../../src/database/repositories/invite.repository';
import { OutboxEventRepository } from '../../src/database/repositories/outbox-event.repository';
import { GrpcClientService } from '../../src/grpc-client';
import { InvitesService } from '../../src/invites/invites.service';
import { OutboxService } from '../../src/outbox/outbox.service';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

const TOKEN = 'tok-pg-claim-0001';

describe('InvitesService.claim on real PostgreSQL', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let invites: InviteRepository;
  let outboxRepo: OutboxEventRepository;
  let grpc: { callInitiateWorkflow: jest.Mock };
  let service: InvitesService;

  const jwt = { sign: jest.fn().mockReturnValue('scoped.jwt') };

  interface World {
    hrId: string;
    candidateId: string;
    campaignId: string;
    inviteId: string;
    candidateUser: { id: string; email: string };
  }

  async function seedWorld(
    opts: { expiresInSeconds?: number; inviteStatus?: string } = {},
  ): Promise<World> {
    const hr = await fx.user('hr@acme.test', ['recruiter']);
    const org = await fx.org(hr.id);
    const jd = await fx.jobDescription(hr.id);
    const campaignId = await fx.campaign(org, hr.id, jd);
    const candidateId = await fx.candidate(org, 'cand@acme.test');
    await fx.campaignCandidate(campaignId, candidateId);
    const inviteId = await fx.invite(
      campaignId,
      candidateId,
      TOKEN,
      opts.expiresInSeconds ?? 3600,
    );
    if (opts.inviteStatus) {
      await ctx.db.query(`UPDATE invites SET status = $1 WHERE id = $2`, [
        opts.inviteStatus,
        inviteId,
      ]);
    }
    const candidateUser = await fx.user('cand@acme.test', ['candidate']);
    return { hrId: hr.id, candidateId, campaignId, inviteId, candidateUser };
  }

  const payload = (u: { id: string; email: string }) => ({
    sub: u.id,
    email: u.email,
    roles: ['candidate'],
  });

  const inviteStatus = async (id: string) =>
    (
      await ctx.db.query<{ status: string; session_id: string | null }>(
        `SELECT status, session_id FROM invites WHERE id = $1`,
        [id],
      )
    ).rows[0];

  const ccStatus = async (campaignId: string, candidateId: string) =>
    (
      await ctx.db.query<{ status: string }>(
        `SELECT status FROM campaign_candidates WHERE campaign_id = $1 AND candidate_id = $2`,
        [campaignId, candidateId],
      )
    ).rows[0].status;

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
    invites = new InviteRepository(ctx.db);
    outboxRepo = new OutboxEventRepository(ctx.db);
  });
  afterAll(async () => ctx.close());

  beforeEach(async () => {
    await resetDatabase(ctx.db);
    grpc = { callInitiateWorkflow: jest.fn().mockResolvedValue(undefined) };
    service = new InvitesService(
      invites,
      new ConsentRepository(ctx.db),
      ctx.tx,
      jwt as unknown as JwtService,
      new OutboxService(outboxRepo),
      grpc as unknown as GrpcClientService,
    );
  });

  it('creates exactly one session, one session.created outbox event and moves statuses to IN_PROGRESS', async () => {
    const w = await seedWorld();
    const result = await service.claim(TOKEN, payload(w.candidateUser));

    expect(result.resume).toBe(false);
    expect(result.has_consent).toBe(false);
    const inv = await inviteStatus(w.inviteId);
    expect(inv.status).toBe('IN_PROGRESS');
    expect(inv.session_id).toBe(result.session_id);
    expect(await ccStatus(w.campaignId, w.candidateId)).toBe('IN_PROGRESS');
    expect(await count(ctx.db, 'interview_sessions')).toBe(1);
    expect(
      await count(ctx.db, 'outbox_events', `event_type = 'session.created'`),
    ).toBe(1);
    const linked = await ctx.db.query<{ user_id: string }>(
      `SELECT user_id FROM candidates WHERE id = $1`,
      [w.candidateId],
    );
    expect(linked.rows[0].user_id).toBe(w.candidateUser.id);
    expect(grpc.callInitiateWorkflow).toHaveBeenCalledTimes(1);
  });

  it('two concurrent claims of the same token by the same user create ONE session (row lock serialises them)', async () => {
    const w = await seedWorld();
    const user = payload(w.candidateUser);

    const [a, b] = await Promise.all([
      service.claim(TOKEN, user),
      service.claim(TOKEN, user),
    ]);

    expect(a.session_id).toBe(b.session_id);
    expect([a.resume, b.resume].sort()).toEqual([false, true]); // one creates, one resumes
    expect(await count(ctx.db, 'interview_sessions')).toBe(1);
    expect(
      await count(ctx.db, 'outbox_events', `event_type = 'session.created'`),
    ).toBe(1);
    expect((await inviteStatus(w.inviteId)).status).toBe('IN_PROGRESS');
  });

  it('two concurrent claims by different accounts: exactly one wins, the other is Forbidden', async () => {
    const w = await seedWorld();
    const other = await fx.user('someone-else@acme.test');

    const results = await Promise.allSettled([
      service.claim(TOKEN, payload(w.candidateUser)),
      service.claim(TOKEN, payload(other)),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ForbiddenException);
    expect(await count(ctx.db, 'interview_sessions')).toBe(1);
  });

  it('an expired invite is committed as EXPIRED and surfaces 410 after commit', async () => {
    const w = await seedWorld({ expiresInSeconds: -60 });

    await expect(
      service.claim(TOKEN, payload(w.candidateUser)),
    ).rejects.toThrow(new GoneException('Invite has expired'));

    expect((await inviteStatus(w.inviteId)).status).toBe('EXPIRED');
    expect(await ccStatus(w.campaignId, w.candidateId)).toBe('EXPIRED');
    expect(await count(ctx.db, 'interview_sessions')).toBe(0);
    expect(grpc.callInitiateWorkflow).not.toHaveBeenCalled();
  });

  it('a failure mid-transaction (outbox write) rolls back session, link and statuses', async () => {
    const w = await seedWorld();
    const failing = new InvitesService(
      invites,
      new ConsentRepository(ctx.db),
      ctx.tx,
      jwt as unknown as JwtService,
      {
        publishEvent: jest.fn().mockRejectedValue(new Error('outbox down')),
      } as unknown as OutboxService,
      grpc as unknown as GrpcClientService,
    );

    await expect(
      failing.claim(TOKEN, payload(w.candidateUser)),
    ).rejects.toThrow('outbox down');

    const inv = await inviteStatus(w.inviteId);
    expect(inv.status).toBe('PENDING');
    expect(inv.session_id).toBeNull();
    expect(await ccStatus(w.campaignId, w.candidateId)).toBe('PENDING');
    expect(await count(ctx.db, 'interview_sessions')).toBe(0);
    expect(await count(ctx.db, 'outbox_events')).toBe(0);
    const linked = await ctx.db.query<{ user_id: string | null }>(
      `SELECT user_id FROM candidates WHERE id = $1`,
      [w.candidateId],
    );
    expect(linked.rows[0].user_id).toBeNull();
  });

  it('a mismatching account email is rejected and changes nothing', async () => {
    const w = await seedWorld();
    const other = await fx.user('intruder@acme.test');
    await expect(service.claim(TOKEN, payload(other))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect((await inviteStatus(w.inviteId)).status).toBe('PENDING');
    expect(await count(ctx.db, 'interview_sessions')).toBe(0);
  });

  it.each(['REVOKED', 'COMPLETED'])(
    'a %s invite is Gone and untouched',
    async (status) => {
      const w = await seedWorld({ inviteStatus: status });
      await expect(
        service.claim(TOKEN, payload(w.candidateUser)),
      ).rejects.toBeInstanceOf(GoneException);
      expect((await inviteStatus(w.inviteId)).status).toBe(status);
      expect(await count(ctx.db, 'interview_sessions')).toBe(0);
    },
  );

  it('an unknown token is NotFound', async () => {
    const w = await seedWorld();
    await expect(
      service.claim('missing-token', payload(w.candidateUser)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a workflow-start failure after commit keeps the claim (503) so a retry can resume', async () => {
    const w = await seedWorld();
    grpc.callInitiateWorkflow.mockRejectedValueOnce(new Error('temporal down'));

    await expect(
      service.claim(TOKEN, payload(w.candidateUser)),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect((await inviteStatus(w.inviteId)).status).toBe('IN_PROGRESS');
    expect(await count(ctx.db, 'interview_sessions')).toBe(1);

    const retry = await service.claim(TOKEN, payload(w.candidateUser));
    expect(retry.resume).toBe(true);
    expect(await count(ctx.db, 'interview_sessions')).toBe(1);
  });

  it('a system_failed prior session is replaced by a fresh one on re-claim', async () => {
    const w = await seedWorld();
    const first = await service.claim(TOKEN, payload(w.candidateUser));
    await ctx.db.query(
      `UPDATE interview_sessions SET status = 'system_failed' WHERE id = $1`,
      [first.session_id],
    );

    const second = await service.claim(TOKEN, payload(w.candidateUser));
    expect(second.session_id).not.toBe(first.session_id);
    expect(second.resume).toBe(false);
    expect(await count(ctx.db, 'interview_sessions')).toBe(2);
  });

  it('verify() flips a due invite to EXPIRED before reading it', async () => {
    const w = await seedWorld({ expiresInSeconds: -5 });
    const view = await service.verify(TOKEN);
    expect(view.status).toBe('EXPIRED');
    expect((await inviteStatus(w.inviteId)).status).toBe('EXPIRED');
  });
});
