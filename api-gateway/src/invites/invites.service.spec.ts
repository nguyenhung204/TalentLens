import { GoneException, ServiceUnavailableException } from '@nestjs/common';
import { InvitesService } from './invites.service';

function build(invites: Record<string, jest.Mock>) {
  return new InvitesService(
    invites as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
}

describe('InvitesService.generate', () => {
  it('rejects an expired campaign before reading questions or inserting an invite', async () => {
    const invites = {
      findCampaignForMember: jest.fn().mockResolvedValue({
        status: 'published',
        expires_at: new Date(Date.now() - 1_000),
      }),
      findPendingForMember: jest.fn(),
      listCampaignQuestions: jest.fn(),
      createIfPublishedForMember: jest.fn(),
      setCandidateStatus: jest.fn(),
    };
    const service = build(invites);

    await expect(
      service.generate('user-1', {
        campaign_id: 'campaign-1',
        candidate_id: 'candidate-1',
      }),
    ).rejects.toBeInstanceOf(GoneException);
    expect(invites.findCampaignForMember).toHaveBeenCalledTimes(1);
    expect(invites.findPendingForMember).not.toHaveBeenCalled();
    expect(invites.listCampaignQuestions).not.toHaveBeenCalled();
    expect(invites.createIfPublishedForMember).not.toHaveBeenCalled();
  });

  it('inserts through the atomic repository guard and marks the candidate pending', async () => {
    const invites = {
      findCampaignForMember: jest.fn().mockResolvedValue({
        status: 'published',
        expires_at: new Date(Date.now() + 60_000),
      }),
      findPendingForMember: jest.fn().mockResolvedValue(null),
      listCampaignQuestions: jest.fn().mockResolvedValue([
        {
          question_text: 'Question?',
          expected_answer: 'Answer',
          language: 'en',
          source: 'hr',
          sort_order: 0,
          question_bank_item_id: null,
        },
      ]),
      createIfPublishedForMember: jest.fn().mockResolvedValue({
        token: 'token',
        expires_at: new Date(Date.now() + 60_000),
      }),
      setCandidateStatus: jest.fn(),
    };
    const service = build(invites);

    const result = await service.generate('user-1', {
      campaign_id: 'campaign-1',
      candidate_id: 'candidate-1',
    });

    expect(result.invite_url).toBe('/i/token');
    expect(invites.createIfPublishedForMember).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignId: 'campaign-1',
        candidateId: 'candidate-1',
        userId: 'user-1',
        questionsSnapshotJson: expect.stringContaining('Question?'),
      }),
    );
    expect(invites.setCandidateStatus).toHaveBeenCalledWith(
      'campaign-1',
      'candidate-1',
      'PENDING',
    );
  });
});

describe('InvitesService.claim', () => {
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
    const tx = {
      execute: jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
        const result = await work({ id: 'client' });
        calls.push('commit');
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
    const service = new InvitesService(
      invites as any,
      consents as any,
      tx as any,
      jwt as any,
      outbox as any,
      grpc as any,
    );
    return { service, invites, grpc, jwt, outbox, calls };
  }

  it('commits the expiry and then throws 410 for an expired invite', async () => {
    const { service, invites, grpc, jwt, calls } = setup({
      expires_at: new Date(Date.now() - 1_000),
    });

    await expect(service.claim('tok', USER)).rejects.toBeInstanceOf(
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
    const { service, invites, grpc, outbox, calls } = setup();

    const result = await service.claim('tok', USER);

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
    const { service, grpc, jwt, calls } = setup();
    grpc.callInitiateWorkflow.mockRejectedValue(new Error('14 UNAVAILABLE'));

    await expect(service.claim('tok', USER)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(calls).toEqual(['commit']);
    expect(jwt.sign).not.toHaveBeenCalled();
  });
});
