import { Injectable, NotFoundException } from '@nestjs/common';
import { CampaignRepository, CvImportRepository } from '../../../database';
import { ConfirmImportDraftDto } from '../../dto';
import { requireScopedCampaign } from '../scoped-campaign';

/** Edit the extracted contact fields of an import item that is still a draft. */
@Injectable()
export class UpdateImportDraftUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly imports: CvImportRepository,
  ) {}

  async execute(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    await requireScopedCampaign(this.campaigns, userId, campaignId);
    const row = await this.imports.updateDraftFields({
      itemId,
      campaignId,
      email: dto.email,
      fullName: dto.full_name,
      phone: dto.phone ?? null,
    });
    if (!row) {
      throw new NotFoundException('Import item not found or not editable');
    }
    return row;
  }
}
