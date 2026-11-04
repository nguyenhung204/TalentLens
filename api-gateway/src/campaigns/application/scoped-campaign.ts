import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { CampaignRepository } from '../../database';
import type { CampaignRow } from '../../database/repositories/campaign.repository';

/** Loads a campaign visible to the user or throws the 404 the API contract expects. */
export async function requireScopedCampaign(
  campaigns: Pick<CampaignRepository, 'findScoped'>,
  userId: string,
  campaignId: string,
): Promise<CampaignRow> {
  const campaign = await campaigns.findScoped(userId, campaignId);
  if (!campaign) throw new NotFoundException('Campaign not found');
  return campaign;
}

/** Throws the 403 the API contract expects when the user is not an org member. */
export async function assertOrgMember(
  campaigns: Pick<CampaignRepository, 'isOrgMember'>,
  userId: string,
  orgId: string,
): Promise<void> {
  if (!(await campaigns.isOrgMember(userId, orgId))) {
    throw new ForbiddenException('Organization access denied');
  }
}
