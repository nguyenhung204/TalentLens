import { Injectable } from '@nestjs/common';
import { CvRepository } from '../../database';
import { CampaignJdContext, toCampaignJdContext } from '../domain/jd-context';
import { verifyCvOwnership } from './owned-cv';

/**
 * Resolve the campaign + JD text linked to this CV (via campaign_candidates
 * or cv_import_items). Used so HR never has to re-paste the campaign JD.
 */
@Injectable()
export class GetCampaignJdContextUseCase {
  constructor(private readonly cvRepo: CvRepository) {}

  async execute(userId: string, fileId: string): Promise<CampaignJdContext> {
    await verifyCvOwnership(this.cvRepo, userId, fileId);

    const row = await this.cvRepo.findCampaignJdContext(fileId);

    return toCampaignJdContext(row);
  }
}
