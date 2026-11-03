import { NotFoundException } from '@nestjs/common';
import { GetInvitationEmailDraftsUseCase } from './get-invitation-email-drafts.use-case';
import { composerWith, INVITE, txWith } from './testing/invite.fixture';

function build(invite: unknown) {
  const tx = txWith();
  const repo = { findInviteDetails: jest.fn().mockResolvedValue(invite) };
  const grpc = {
    callGenerateInvitationEmailDrafts: jest.fn().mockResolvedValue({ ok: 1 }),
  };
  const useCase = new GetInvitationEmailDraftsUseCase(
    composerWith(tx, repo),
    grpc as never,
  );
  return { useCase, grpc, tx, repo };
}

describe('GetInvitationEmailDraftsUseCase', () => {
  it('maps the invite into the gRPC request', async () => {
    const { useCase, grpc, tx, repo } = build(INVITE);
    await expect(
      useCase.execute({ inviteId: 'inv-1', actorUserId: 'u' }),
    ).resolves.toEqual({ ok: 1 });
    expect(repo.findInviteDetails).toHaveBeenCalledWith(
      'inv-1',
      'u',
      tx.client,
    );
    expect(grpc.callGenerateInvitationEmailDrafts).toHaveBeenCalledWith({
      inviteId: 'inv-1',
      candidateName: 'Alex & Morgan',
      candidateEmail: 'alex@example.com',
      jobTitle: 'Backend Engineer',
      organizationName: 'TalentLens',
      interviewUrl: 'https://app.example.com/i/invite-token',
      expiresAt: '2026-10-24T09:00:00.000Z',
      recruiterName: 'Sam',
      language: 'vi',
    });
    // the invite read committed before the gRPC call
    expect(tx.commit.mock.invocationCallOrder[0]).toBeLessThan(
      grpc.callGenerateInvitationEmailDrafts.mock.invocationCallOrder[0],
    );
  });

  it('404 message when the invite is not visible; no gRPC call', async () => {
    const { useCase, grpc } = build(null);
    await expect(
      useCase.execute({ inviteId: 'x', actorUserId: 'u' }),
    ).rejects.toThrow(
      new NotFoundException('Invite not found or access denied'),
    );
    expect(grpc.callGenerateInvitationEmailDrafts).not.toHaveBeenCalled();
  });
});
