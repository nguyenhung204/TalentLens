import { Injectable, NotFoundException } from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { BulkAudienceRepository } from '../../database/repositories/bulk-audience.repository';
import type { BulkAudienceFilter } from '../../database/types/hr-views.types';
import { assertOrgMember } from '../../campaigns/application/scoped-campaign';
import {
  AUDIENCE_SAMPLE_SIZE,
  audienceHash,
  MAX_BULK_RECIPIENTS,
  parseAudienceScope,
} from '../domain/bulk-audience-rules';
import type { BulkAudienceCommand, BulkAudienceResult } from '../mail.types';

/** Membership, then the campaign must belong to the organization (else 404). */
export async function loadAudienceFilter(
  campaigns: Pick<CampaignRepository, 'isOrgMember'>,
  audience: Pick<BulkAudienceRepository, 'findCampaignInOrg'>,
  command: BulkAudienceCommand,
): Promise<BulkAudienceFilter> {
  await assertOrgMember(campaigns, command.actorUserId, command.organizationId);
  const campaign = await audience.findCampaignInOrg(
    command.organizationId,
    command.campaignId,
  );
  if (!campaign) throw new NotFoundException('Campaign not found');
  const q = (command.q ?? '').trim();
  return {
    organizationId: command.organizationId,
    campaignId: command.campaignId,
    mailed: parseAudienceScope(command.mailed),
    q: q.length > 0 ? q : null,
    now: new Date(),
  };
}

/** Preview of a campaign-wide invitation mail (POST /mail/bulk-send/audience). */
@Injectable()
export class ResolveBulkAudienceUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly audience: BulkAudienceRepository,
  ) {}

  async execute(command: BulkAudienceCommand): Promise<BulkAudienceResult> {
    const filter = await loadAudienceFilter(
      this.campaigns,
      this.audience,
      command,
    );
    // Same resolver (and cap + 1) as by-filter, so the hash covers exactly
    // the ids a send would target right now.
    const [counts, sample, inviteIds] = await Promise.all([
      this.audience.summarize(filter),
      this.audience.sample(filter, AUDIENCE_SAMPLE_SIZE),
      this.audience.resolveInviteIds(filter, MAX_BULK_RECIPIENTS + 1),
    ]);
    return {
      campaign_id: filter.campaignId,
      eligible: counts.eligible,
      max: MAX_BULK_RECIPIENTS,
      skipped: {
        no_invite: counts.no_invite,
        not_pending: counts.not_pending,
        expired: counts.expired,
        revoked: counts.revoked,
        // Only the default scope leaves already-mailed invites out.
        already_mailed: filter.mailed === 'not_mailed' ? counts.mailed : 0,
        missing_email: counts.missing_email,
        campaign_closed: counts.campaign_closed,
      },
      sample,
      audience_hash:
        inviteIds.length <= MAX_BULK_RECIPIENTS
          ? audienceHash(inviteIds)
          : null,
    };
  }
}
