import { NotFoundException } from '@nestjs/common';
import { RevokeInviteUseCase } from './revoke-invite.use-case';

function build(invites: Record<string, jest.Mock>) {
  return new RevokeInviteUseCase(invites as any);
}

describe('RevokeInviteUseCase', () => {
  it('revokes the active invite for a member and mirrors REVOKED onto the campaign candidate', async () => {
    const revoked = {
      id: 'inv-1',
      campaign_id: 'camp-1',
      candidate_id: 'cand-1',
      status: 'REVOKED',
    };
    const invites = {
      revokeActiveForMember: jest.fn().mockResolvedValue(revoked),
      setCandidateStatus: jest.fn().mockResolvedValue(undefined),
    };

    const result = await build(invites).execute('user-1', 'tok');

    expect(invites.revokeActiveForMember).toHaveBeenCalledWith('tok', 'user-1');
    expect(invites.setCandidateStatus).toHaveBeenCalledWith(
      'camp-1',
      'cand-1',
      'REVOKED',
    );
    expect(result).toBe(revoked);
  });

  it('answers 404 "Active invite not found or access denied" and writes nothing when no active invite matches', async () => {
    const invites = {
      revokeActiveForMember: jest.fn().mockResolvedValue(null),
      setCandidateStatus: jest.fn(),
    };
    await expect(build(invites).execute('user-1', 'tok')).rejects.toThrow(
      new NotFoundException('Active invite not found or access denied'),
    );
    expect(invites.setCandidateStatus).not.toHaveBeenCalled();
  });
});
