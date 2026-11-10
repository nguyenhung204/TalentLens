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
import { UserRepository } from '../../src/database/repositories/user.repository';
import { ClaimInviteUseCase } from '../../src/invites/application/claim-invite.use-case';
import { VerifyInviteUseCase } from '../../src/invites/application/verify-invite.use-case';
import { OutboxService } from '../../src/outbox/outbox.service';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

const TOKEN = 'tok-pg-claim-0001';

describe('ClaimInviteUseCase / VerifyInviteUseCase on real PostgreSQL', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let invites: InviteRepository;
  let outboxRepo: OutboxEventRepository;
  let grpc: { callInitiateWorkflow: jest.Mock };
  let claim: ClaimInviteUseCase;
  let verify: VerifyInviteUseCase;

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
    claim = new ClaimInviteUseCase(
      invites,
      new ConsentRepository(ctx.db),
      ctx.tx,
      jwt as unknown as JwtService,
      new OutboxService(outboxRepo),
      grpc,
      new UserRepository(ctx.db),
    );
    verify = new VerifyInviteUseCase(invites);
  });

  it('creates exactly one session, one session.created outbox event and moves statuses to IN_PROGRESS', async () => {
    const w = await seedWorld();
    const result = await claim.execute(TOKEN, payload(w.candidateUser));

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

  // Concurrency contract (I8): `lockForClaim` (SELECT ... FOR UPDATE) is the
  // FIRST statement of the claim transaction, so N requests for one token
  // serialise on the invite row; every waiter reads the winner's committed
  // session_id after the lock is released and resumes it instead of creating
  // another session. Pool is 10 connections (setup.ts), N=5 leaves headroom.
  it('N=5 concurrent claims by the same user: one session, one outbox event, all responses share session_id, exactly one resume=false, workflow ensured 5 times', async () => {
    const w = await seedWorld();
    const user = payload(w.candidateUser);
    const N = 5;

    const results = await Promise.all(
      Array.from({ length: N }, () => claim.execute(TOKEN, user)),
    );

    expect(results).toHaveLength(N);
    expect(new Set(results.map((r) => r.session_id)).size).toBe(1);
    expect(results.filter((r) => r.resume === false)).toHaveLength(1);
    expect(results.filter((r) => r.resume === true)).toHaveLength(N - 1);
    expect(await count(ctx.db, 'interview_sessions')).toBe(1);
    expect(
      await count(ctx.db, 'outbox_events', `event_type = 'session.created'`),
    ).toBe(1);
    expect((await inviteStatus(w.inviteId)).status).toBe('IN_PROGRESS');
    expect(await ccStatus(w.campaignId, w.candidateId)).toBe('IN_PROGRESS');

    const sessionId = results[0].session_id;
    expect(grpc.callInitiateWorkflow).toHaveBeenCalledTimes(N);
    for (const call of grpc.callInitiateWorkflow.mock.calls) {
      expect(call[0]).toMatchObject({ sessionId, userId: user.sub });
    }
  });

  it("the waiting requests observe the winner's commit: the invite row points at the shared session", async () => {
    const w = await seedWorld();
    const user = payload(w.candidateUser);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => claim.execute(TOKEN, user)),
    );

    const shared = results[0].session_id;
    const inv = await inviteStatus(w.inviteId);
    expect(inv.session_id).toBe(shared);
    expect(results.every((r) => r.session_id === inv.session_id)).toBe(true);
    const sessions = await ctx.db.query<{ id: string; invite_id: string }>(
      `SELECT id, invite_id FROM interview_sessions`,
    );
    expect(sessions.rows).toEqual([{ id: shared, invite_id: w.inviteId }]);
  });

  it('two concurrent claims by different accounts: exactly one wins, the other is Forbidden', async () => {
    const w = await seedWorld();
    const other = await fx.user('someone-else@acme.test');

    const results = await Promise.allSettled([
      claim.execute(TOKEN, payload(w.candidateUser)),
      claim.execute(TOKEN, payload(other)),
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
      claim.execute(TOKEN, payload(w.candidateUser)),
    ).rejects.toThrow(new GoneException('Invite has expired'));

    expect((await inviteStatus(w.inviteId)).status).toBe('EXPIRED');
    expect(await ccStatus(w.campaignId, w.candidateId)).toBe('EXPIRED');
    expect(await count(ctx.db, 'interview_sessions')).toBe(0);
    expect(grpc.callInitiateWorkflow).not.toHaveBeenCalled();
  });

  it('a failure mid-transaction (outbox write) rolls back session, link and statuses', async () => {
    const w = await seedWorld();
    const failing = new ClaimInviteUseCase(
      invites,
      new ConsentRepository(ctx.db),
      ctx.tx,
      jwt as unknown as JwtService,
      {
        publishEvent: jest.fn().mockRejectedValue(new Error('outbox down')),
      } as unknown as OutboxService,
      grpc,
      new UserRepository(ctx.db),
    );

    await expect(
      failing.execute(TOKEN, payload(w.candidateUser)),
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

  it('a locked account: 403 Account disabled, no session, no outbox, invite untouched (AC1.3)', async () => {
    const w = await seedWorld();
    await ctx.db.query(
      `UPDATE users SET disabled_at = NOW(), disabled_reason = 'pg' WHERE id = $1`,
      [w.candidateUser.id],
    );
    jwt.sign.mockClear();

    await expect(
      claim.execute(TOKEN, payload(w.candidateUser)),
    ).rejects.toThrow(new ForbiddenException('Account disabled'));

    expect(await count(ctx.db, 'interview_sessions')).toBe(0);
    expect(await count(ctx.db, 'outbox_events')).toBe(0);
    const inv = await inviteStatus(w.inviteId);
    expect(inv).toEqual({ status: 'PENDING', session_id: null });
    expect(await ccStatus(w.campaignId, w.candidateId)).toBe('PENDING');
    const linked = await ctx.db.query<{ user_id: string | null }>(
      `SELECT user_id FROM candidates WHERE id = $1`,
      [w.candidateId],
    );
    expect(linked.rows[0].user_id).toBeNull();
    expect(grpc.callInitiateWorkflow).not.toHaveBeenCalled();
    expect(jwt.sign).not.toHaveBeenCalled();
  });

  it('signs the roles stored in the DB, not the JWT roles (AC1.2)', async () => {
    const w = await seedWorld();
    await ctx.db.query(
      `UPDATE users SET roles = ARRAY['candidate','recruiter'] WHERE id = $1`,
      [w.candidateUser.id],
    );
    jwt.sign.mockClear();
    await claim.execute(TOKEN, payload(w.candidateUser));
    expect(jwt.sign).toHaveBeenCalledTimes(1);
    expect(jwt.sign.mock.calls[0][0]).toMatchObject({
      roles: ['candidate', 'recruiter'],
    });
  });

  it('a mismatching account email is rejected and changes nothing', async () => {
    const w = await seedWorld();
    const other = await fx.user('intruder@acme.test');
    await expect(claim.execute(TOKEN, payload(other))).rejects.toBeInstanceOf(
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
        claim.execute(TOKEN, payload(w.candidateUser)),
      ).rejects.toBeInstanceOf(GoneException);
      expect((await inviteStatus(w.inviteId)).status).toBe(status);
      expect(await count(ctx.db, 'interview_sessions')).toBe(0);
    },
  );

  it('an unknown token is NotFound', async () => {
    const w = await seedWorld();
    await expect(
      claim.execute('missing-token', payload(w.candidateUser)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a workflow-start failure after commit keeps the claim (503) so a retry can resume', async () => {
    const w = await seedWorld();
    grpc.callInitiateWorkflow.mockRejectedValueOnce(new Error('temporal down'));

    await expect(
      claim.execute(TOKEN, payload(w.candidateUser)),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect((await inviteStatus(w.inviteId)).status).toBe('IN_PROGRESS');
    expect(await count(ctx.db, 'interview_sessions')).toBe(1);

    const retry = await claim.execute(TOKEN, payload(w.candidateUser));
    expect(retry.resume).toBe(true);
    expect(await count(ctx.db, 'interview_sessions')).toBe(1);
  });

  it('a system_failed prior session is replaced by a fresh one on re-claim', async () => {
    const w = await seedWorld();
    const first = await claim.execute(TOKEN, payload(w.candidateUser));
    await ctx.db.query(
      `UPDATE interview_sessions SET status = 'system_failed' WHERE id = $1`,
      [first.session_id],
    );

    const second = await claim.execute(TOKEN, payload(w.candidateUser));
    expect(second.session_id).not.toBe(first.session_id);
    expect(second.resume).toBe(false);
    expect(await count(ctx.db, 'interview_sessions')).toBe(2);
  });

  it('verify() flips a due invite to EXPIRED before reading it', async () => {
    const w = await seedWorld({ expiresInSeconds: -5 });
    const view = await verify.execute(TOKEN);
    expect(view.status).toBe('EXPIRED');
    expect((await inviteStatus(w.inviteId)).status).toBe('EXPIRED');
  });
});
