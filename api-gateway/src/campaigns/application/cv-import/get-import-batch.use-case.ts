import { Injectable, NotFoundException } from '@nestjs/common';
import { CampaignRepository, CvImportRepository } from '../../../database';
import { requireScopedCampaign } from '../scoped-campaign';

/** An import batch of the campaign together with its items. */
@Injectable()
export class GetImportBatchUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly imports: CvImportRepository,
  ) {}

  async execute(userId: string, campaignId: string, batchId: string) {
    await requireScopedCampaign(this.campaigns, userId, campaignId);
    const batch = await this.imports.findBatch(batchId, campaignId);
    if (!batch) throw new NotFoundException('Import batch not found');

    const items = await this.imports.listItemsByBatch(batchId);
    return { ...batch, items };
  }
}
