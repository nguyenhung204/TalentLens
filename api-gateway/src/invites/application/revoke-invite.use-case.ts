import { Injectable, NotFoundException } from '@nestjs/common';
import { InviteRepository } from '../../database';

/** Revoke an active invite of a campaign the user's organization owns. */
@Injectable()
export class RevokeInviteUseCase {
  constructor(private readonly invites: InviteRepository) {}

  async execute(userId: string, token: string) {
    const revoked = await this.invites.revokeActiveForMember(token, userId);
    if (!revoked) {
      throw new NotFoundException('Active invite not found or access denied');
    }
    await this.invites.setCandidateStatus(
      revoked.campaign_id,
      revoked.candidate_id,
      'REVOKED',
    );
    return revoked;
  }
}
