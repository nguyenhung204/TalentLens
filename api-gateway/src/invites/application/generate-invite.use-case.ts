import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { InviteRepository } from '../../database';
import { assertCampaignNotExpired } from '../../campaigns/campaign-expiration';
import { GenerateInviteDto } from '../dto';
import {
  buildQuestionsSnapshot,
  resolveInviteExpiry,
} from '../domain/invite-expiry';

/**
 * Issue (or return the pending) invite for a campaign candidate. No
 * transaction: the repository insert is the atomic guard; the candidate
 * status flip follows it (behaviour preserved from InvitesService.generate).
 */
@Injectable()
export class GenerateInviteUseCase {
  constructor(private readonly invites: InviteRepository) {}

  async execute(userId: string, dto: GenerateInviteDto) {
    const campaign = await this.invites.findCampaignForMember(
      dto.campaign_id,
      userId,
    );
    if (!campaign) {
      throw new NotFoundException('Campaign not found or access denied');
    }
    if (campaign.status !== 'published') {
      throw new BadRequestException(
        'Campaign must be published before generating invites',
      );
    }
    assertCampaignNotExpired(campaign.expires_at);

    const existing = await this.invites.findPendingForMember(
      dto.campaign_id,
      dto.candidate_id,
      userId,
    );
    if (existing) {
      return {
        ...existing,
        invite_url: '/i/' + existing.token,
      };
    }

    const expiresAt = resolveInviteExpiry(campaign.expires_at, dto.expires_at);
    const token = crypto.randomBytes(32).toString('base64url');

    const questions = await this.invites.listCampaignQuestions(dto.campaign_id);
    if (questions.length === 0) {
      throw new BadRequestException(
        'Campaign needs at least one interview question before generating invites',
      );
    }
    const questionsSnapshot = buildQuestionsSnapshot(questions);

    const created = await this.invites.createIfPublishedForMember({
      campaignId: dto.campaign_id,
      candidateId: dto.candidate_id,
      token,
      expiresAt,
      userId,
      questionsSnapshotJson: JSON.stringify(questionsSnapshot),
    });
    if (!created) {
      throw new NotFoundException(
        'Published campaign candidate not found or access denied',
      );
    }
    await this.invites.setCandidateStatus(
      dto.campaign_id,
      dto.candidate_id,
      'PENDING',
    );
    const inviteUrl = `/i/${created.token}`;
    return {
      ...created,
      invite_url: inviteUrl,
    };
  }
}
