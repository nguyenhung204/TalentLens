import { BadRequestException, GoneException, Injectable } from '@nestjs/common';
import { CampaignRepository, CvImportRepository } from '../../../database';
import { assertCampaignNotExpired } from '../../campaign-expiration';
import { acceptsCvImport } from '../../domain/campaign-rules';
import { requireScopedCampaign } from '../scoped-campaign';

/** Open a CV import batch on a draft/published, non-expired campaign. */
@Injectable()
export class CreateImportBatchUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly imports: CvImportRepository,
  ) {}

  async execute(userId: string, campaignId: string) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    assertCampaignNotExpired(campaign.expires_at);
    if (!acceptsCvImport(campaign.status)) {
      throw new BadRequestException(
        'CV import is only allowed for draft or published campaigns',
      );
    }
    const batch = await this.imports.createBatchIfCampaignActive({
      campaignId,
      organizationId: campaign.organization_id,
      createdBy: userId,
    });
    if (!batch) throw new GoneException('Campaign has expired');
    return batch;
  }
}
