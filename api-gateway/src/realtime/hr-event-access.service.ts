import { Injectable } from '@nestjs/common';
import { HrEventAccessRepository } from '../database';

/**
 * Authorizes HR users to join campaign/candidate rooms on the `/events`
 * namespace. The gateway is transport-only and depends on this service.
 */
@Injectable()
export class HrEventAccessService {
  constructor(private readonly access: HrEventAccessRepository) {}

  /** True when the user shares an organization that owns the campaign. */
  canAccessCampaign(userId: string, campaignId: string): Promise<boolean> {
    return this.access.canAccessCampaign(userId, campaignId);
  }

  /** True when the user shares an organization owning a campaign the candidate belongs to. */
  canAccessCandidate(userId: string, candidateId: string): Promise<boolean> {
    return this.access.canAccessCandidate(userId, candidateId);
  }
}
