import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { CampaignRepository, CvImportRepository } from '../../database';
import { HrEventsGateway } from '../../realtime/hr-events.gateway';
import { isPublishable } from '../domain/campaign-rules';
import { requireScopedCampaign } from './scoped-campaign';

/**
 * Publish a draft that has at least one question and no pending CV imports,
 * then notify HR clients (WebSocket) after the row is written.
 * Legacy quirk kept on purpose: the emitted `updatedAt` is `created_at`.
 */
@Injectable()
export class PublishCampaignUseCase {
  private readonly logger = new Logger(PublishCampaignUseCase.name);

  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly imports: CvImportRepository,
    private readonly hrEvents: HrEventsGateway,
  ) {}

  async execute(userId: string, campaignId: string) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    if (!isPublishable(campaign.status)) {
      throw new BadRequestException('Campaign is not a draft');
    }

    if (!(await this.campaigns.hasQuestions(campaignId))) {
      throw new BadRequestException(
        'Add at least one interview question before publishing',
      );
    }

    if (await this.imports.hasPendingImports(campaignId)) {
      throw new BadRequestException(
        'Confirm or remove pending CV imports before publishing',
      );
    }

    const result = await this.campaigns.publish(campaignId);
    this.logger.log(`Campaign ${campaignId} published by ${userId}`);

    // Emit real-time update to clients so they can invalidate queries
    this.hrEvents.emitCampaignUpdated({
      campaignId,
      status: result.status,
      updatedAt: result.created_at.toISOString(),
      updatedBy: userId,
    });

    return result;
  }
}
