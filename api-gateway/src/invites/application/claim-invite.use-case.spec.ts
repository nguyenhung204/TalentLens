import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ClaimInviteUseCase } from './claim-invite.use-case';
import { SCOPED_SESSION_TTL_SECONDS } from '../domain/invite-expiry';

describe('ClaimInviteUseCase', () => {
  const USER = {
    sub: 'user-1',
    email: 'Cand@Example.com',
    roles: ['candidate'],
  } as any;

  function setup(inviteOverrides: Record<string, unknown> = {}) {
    const calls: string[] = [];
    const invite = {
      id: 'inv-1',
      campaign_id: 'camp-1',
      candidate_id: 'cand-1',
      status: 'PENDING',
      email: 'cand@example.com',
      user_id: null,
      session_id: null,
      job_description_id: 'jd-1',
      cv_document_id: null,
      language_preference: 'en',
      expires_at: new Date(Date.now() + 60_000),
      ...inviteOverrides,
    };
    const invites = {
      lockForClaim: jest.fn().mockResolvedValue(invite),
      markExpired: jest.fn().mockResolvedValue(undefined),
      setCandidateStatus: jest.fn().mockResolvedValue(undefined),
      linkCandidateToUser: jest.fn().mockResolvedValue(undefined),
      findSessionStatus: jest.fn(),
      createClaimSession: jest.fn().mockResolvedValue('sess-1'),
      markInProgress: jest.fn().mockResolvedValue(undefined),
    };
    const consents = { findFlags: jest.fn().mockResolvedValue(null) };
    const commit = jest.fn();
    const tx = {
      execute: jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
        const result = await work({ id: 'client' });
        calls.push('commit');
        commit();
        return result;
      }),
    };
    const jwt = {
      sign: jest.fn(() => {
        calls.push('jwt');
        return 'jwt-token';
      }),
    };
    const outbox = { publishEvent: jest.fn().mockResolvedValue(undefined) };
    const grpc = {
      callInitiateWorkflow: jest.fn(async () => {
        calls.push('grpc');
      }),
    };
    const users = {
      findAuthStateForShare: jest
        .fn()
        .mockResolvedValue({ roles: ['candidate'], disabled_at: null }),
      findById: jest
        .fn()
        .mockResolvedValue({ roles: ['candidate'], disabled_at: null }),
    };
    const useCase = new ClaimInviteUseCase(
      invites as any,
      consents as any,
      tx as any,
      jwt as any,
      outbox as any,
      grpc as any,
      users as any,
    );
    return {
      useCase,
      invites,
      consents,
      grpc,
      jwt,
      outbox,
      tx,
      commit,
      calls,
      users,
    };
  }

  const order = (fn: jest.Mock) => fn.mock.invocationCallOrder[0];

  it('commits the expiry and then throws 410 for an expired invite', async () => {
    const { useCase, invites, grpc, jwt, calls } = setup({
      expires_at: new Date(Date.now() - 1_000),
    });

    await expect(useCase.execute('tok', USER)).rejects.toBeInstanceOf(
      GoneException,
    );
    expect(invites.markExpired).toHaveBeenCalledWith(
      expect.anything(),
      'inv-1',
    );
    expect(invites.setCandidateStatus).toHaveBeenCalledWith(
      'camp-1',
      'cand-1',
      'EXPIRED',
      expect.anything(),
    );
    expect(calls).toEqual(['commit']);
    expect(grpc.callInitiateWorkflow).not.toHaveBeenCalled();
    expect(jwt.sign).not.toHaveBeenCalled();
  });

  it('happy path runs the transaction, then gRPC, then signs the scoped jwt', async () => {
    const { useCase, invites, grpc, outbox, calls } = setup();

    const result = await useCase.execute('tok', USER);

    expect(calls).toEqual(['commit', 'grpc', 'jwt']);
    expect(invites.createClaimSession).toHaveBeenCalled();
    expect(outbox.publishEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ eventType: 'session.created' }),
    );
    expect(invites.setCandidateStatus).toHaveBeenCalledWith(
      'camp-1',
      'cand-1',
      'IN_PROGRESS',
      expect.anything(),
    );
    expect(grpc.callInitiateWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-1', hasCv: false }),
    );
    expect(result).toMatchObject({
      access_token: 'jwt-token',
      session_id: 'sess-1',
      resume: false,
      has_consent: false,
    });
  });

  it('answers 503 and issues no token when the workflow engine fails after commit', async () => {
    const { useCase, grpc, jwt, calls } = setup();
    grpc.callInitiateWorkflow.mockRejectedValue(new Error('14 UNAVAILABLE'));

    await expect(useCase.execute('tok', USER)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(calls).toEqual(['commit']);
    expect(jwt.sign).not.toHaveBeenCalled();
  });

  it('side-effect order (I2): lock first, outbox inside the tx callback, commit before gRPC, gRPC before JWT', async () => {
    const { useCase, invites, outbox, grpc, jwt, consents, commit } = setup();

    await useCase.execute('tok', USER);

    // lockForClaim is the first statement of the transaction.
    expect(order(invites.lockForClaim)).toBeLessThan(
      order(invites.linkCandidateToUser),
    );
    expect(order(invites.lockForClaim)).toBeLessThan(
      order(invites.createClaimSession),
    );
    // outbox + status writes happen inside the tx callback (before commit).
    expect(order(outbox.publishEvent)).toBeLessThan(order(commit));
    expect(order(invites.markInProgress)).toBeLessThan(order(commit));
    expect(order(invites.setCandidateStatus)).toBeLessThan(order(commit));
    // commit -> gRPC -> consent read -> JWT.
    expect(order(commit)).toBeLessThan(order(grpc.callInitiateWorkflow));
    expect(order(grpc.callInitiateWorkflow)).toBeLessThan(
      order(consents.findFlags),
    );
    expect(order(consents.findFlags)).toBeLessThan(order(jwt.sign));
    expect(jwt.sign).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: 'user-1',
        session_id: 'sess-1',
        campaign_id: 'camp-1',
        candidate_id: 'cand-1',
        invite_id: 'inv-1',
      }),
      SCOPED_SESSION_TTL_SECONDS,
    );
  });

  it('resumes an in-progress session: no new session, no outbox, resume=true, workflow still ensured', async () => {
    const { useCase, invites, outbox, grpc } = setup({
      status: 'IN_PROGRESS',
      session_id: 'sess-old',
      user_id: 'user-1',
    });
    invites.findSessionStatus.mockResolvedValue('interviewing');

    const result = await useCase.execute('tok', USER);

    expect(invites.createClaimSession).not.toHaveBeenCalled();
    expect(outbox.publishEvent).not.toHaveBeenCalled();
    expect(invites.markInProgress).toHaveBeenCalledWith(
      expect.anything(),
      'inv-1',
      'sess-old',
    );
    expect(grpc.callInitiateWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-old' }),
    );
    expect(result).toMatchObject({ session_id: 'sess-old', resume: true });
  });

  it('replaces a system_failed prior session with a fresh one (resume=false)', async () => {
    const { useCase, invites, outbox } = setup({
      status: 'IN_PROGRESS',
      session_id: 'sess-old',
    });
    invites.findSessionStatus.mockResolvedValue('system_failed');

    const result = await useCase.execute('tok', USER);

    expect(invites.createClaimSession).toHaveBeenCalledTimes(1);
    expect(outbox.publishEvent).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ session_id: 'sess-1', resume: false });
  });

  it('reports has_consent only when every consent flag is set', async () => {
    const { useCase, consents } = setup();
    const acceptedAt = new Date('2026-01-01T00:00:00Z');
    consents.findFlags.mockResolvedValue({
      mic: true,
      camera: true,
      screen: true,
      llm_processing: true,
      accepted_at: acceptedAt,
    });

    const result = await useCase.execute('tok', USER);

    expect(result).toMatchObject({
      has_consent: true,
      consent_accepted_at: acceptedAt,
      language: 'en',
    });
  });

  it.each([
    ['REVOKED', 'Invite has been revoked'],
    ['EXPIRED', 'Invite has expired'],
    ['COMPLETED', 'Interview is already complete'],
  ])(
    'a %s invite is Gone with the exact message and writes nothing',
    async (status, message) => {
      const { useCase, invites, grpc } = setup({ status });
      await expect(useCase.execute('tok', USER)).rejects.toThrow(
        new GoneException(message),
      );
      expect(invites.linkCandidateToUser).not.toHaveBeenCalled();
      expect(grpc.callInitiateWorkflow).not.toHaveBeenCalled();
    },
  );

  it('an unknown token is NotFound "Invite not found"', async () => {
    const { useCase, invites } = setup();
    invites.lockForClaim.mockResolvedValue(null);
    await expect(useCase.execute('tok', USER)).rejects.toThrow(
      new NotFoundException('Invite not found'),
    );
  });

  it('a mismatching account email is Forbidden with the exact message', async () => {
    const { useCase, invites } = setup({ email: 'other@example.com' });
    await expect(useCase.execute('tok', USER)).rejects.toThrow(
      new ForbiddenException(
        'Authenticated account email does not match the candidate',
      ),
    );
    expect(invites.linkCandidateToUser).not.toHaveBeenCalled();
  });

  it('a candidate linked to another account is Forbidden', async () => {
    const { useCase } = setup({ user_id: 'someone-else' });
    await expect(useCase.execute('tok', USER)).rejects.toThrow(
      new ForbiddenException('Candidate is linked to another account'),
    );
  });

  it('a campaign without a job description is a 400', async () => {
    const { useCase } = setup({ job_description_id: null });
    await expect(useCase.execute('tok', USER)).rejects.toThrow(
      new BadRequestException(
        'Campaign needs a job description before an interview can start',
      ),
    );
  });

  it('the 503 after a workflow failure carries the exact message', async () => {
    const { useCase, grpc } = setup();
    grpc.callInitiateWorkflow.mockRejectedValue(new Error('temporal down'));
    await expect(useCase.execute('tok', USER)).rejects.toThrow(
      new ServiceUnavailableException(
        'Interview engine is temporarily unavailable. Please try again shortly.',
      ),
    );
  });

  describe('account state from the DB (B1, B6)', () => {
    const writes = (ctx: ReturnType<typeof setup>) => [
      ctx.invites.linkCandidateToUser,
      ctx.invites.createClaimSession,
      ctx.outbox.publishEvent,
      ctx.invites.markInProgress,
      ctx.invites.setCandidateStatus,
      ctx.invites.markExpired,
      ctx.jwt.sign,
    ];

    it('a locked account is 403 Account disabled with zero writes and no token (AC1.1)', async () => {
      const ctx = setup();
      ctx.users.findAuthStateForShare.mockResolvedValue({
        roles: ['candidate'],
        disabled_at: new Date(),
      });
      await expect(ctx.useCase.execute('tok', USER)).rejects.toThrow(
        new ForbiddenException('Account disabled'),
      );
      for (const fn of writes(ctx)) expect(fn).not.toHaveBeenCalled();
      expect(ctx.grpc.callInitiateWorkflow).not.toHaveBeenCalled();
    });

    it('a locked account is refused even on an expired invite (no markExpired write)', async () => {
      const ctx = setup({ expires_at: new Date(Date.now() - 1_000) });
      ctx.users.findAuthStateForShare.mockResolvedValue({
        roles: ['candidate'],
        disabled_at: new Date(),
      });
      await expect(ctx.useCase.execute('tok', USER)).rejects.toThrow(
        ForbiddenException,
      );
      for (const fn of writes(ctx)) expect(fn).not.toHaveBeenCalled();
    });

    it('a missing user is 401 User not found with zero writes', async () => {
      const ctx = setup();
      ctx.users.findAuthStateForShare.mockResolvedValue(null);
      await expect(ctx.useCase.execute('tok', USER)).rejects.toThrow(
        new UnauthorizedException('User not found'),
      );
      for (const fn of writes(ctx)) expect(fn).not.toHaveBeenCalled();
    });

    it('reads the account right after lockForClaim, inside the transaction', async () => {
      const ctx = setup();
      await ctx.useCase.execute('tok', USER);
      expect(ctx.users.findAuthStateForShare).toHaveBeenCalledWith(
        { id: 'client' },
        'user-1',
      );
      expect(order(ctx.invites.lockForClaim)).toBeLessThan(
        order(ctx.users.findAuthStateForShare),
      );
      expect(order(ctx.users.findAuthStateForShare)).toBeLessThan(
        order(ctx.invites.linkCandidateToUser),
      );
    });

    it('signs the roles read from the DB, not the JWT roles (AC1.2)', async () => {
      const ctx = setup();
      const both = { roles: ['candidate', 'recruiter'], disabled_at: null };
      ctx.users.findAuthStateForShare.mockResolvedValue(both);
      ctx.users.findById.mockResolvedValue(both);
      await ctx.useCase.execute('tok', USER);
      expect(ctx.jwt.sign).toHaveBeenCalledTimes(1);
      expect(ctx.jwt.sign).toHaveBeenCalledWith(
        expect.objectContaining({ roles: ['candidate', 'recruiter'] }),
        SCOPED_SESSION_TTL_SECONDS,
      );
    });

    it('a lock committed during gRPC is 403 and returns no token (AC1.2)', async () => {
      const ctx = setup();
      ctx.users.findById.mockResolvedValue({
        roles: ['candidate'],
        disabled_at: new Date(),
      });
      await expect(ctx.useCase.execute('tok', USER)).rejects.toThrow(
        new ForbiddenException('Account disabled'),
      );
      expect(order(ctx.grpc.callInitiateWorkflow)).toBeLessThan(
        order(ctx.users.findById),
      );
    });

    it('re-signs when roles changed during gRPC', async () => {
      const ctx = setup();
      ctx.users.findAuthStateForShare.mockResolvedValue({
        roles: ['candidate', 'recruiter'],
        disabled_at: null,
      });
      await ctx.useCase.execute('tok', USER);
      expect(ctx.jwt.sign).toHaveBeenCalledTimes(2);
      expect(ctx.jwt.sign).toHaveBeenLastCalledWith(
        expect.objectContaining({ roles: ['candidate'] }),
        SCOPED_SESSION_TTL_SECONDS,
      );
    });
  });
});
