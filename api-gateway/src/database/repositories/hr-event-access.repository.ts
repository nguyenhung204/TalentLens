import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

/** Persistence boundary for realtime room authorization of HR users. */
@Injectable()
export class HrEventAccessRepository extends BaseRepository {
  /** True when the user shares an organization that owns the campaign. */
  async canAccessCampaign(
    userId: string,
    campaignId: string,
  ): Promise<boolean> {
    const result = await this.query(
      `SELECT 1
       FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE c.id = $1 AND om.user_id = $2
       LIMIT 1`,
      [campaignId, userId],
    );
    return result.rows.length > 0;
  }

  /** True when the user shares an organization owning a campaign the candidate belongs to. */
  async canAccessCandidate(
    userId: string,
    candidateId: string,
  ): Promise<boolean> {
    const result = await this.query(
      `SELECT 1
       FROM campaign_candidates cc
       JOIN campaigns c ON c.id = cc.campaign_id
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE cc.candidate_id = $1 AND om.user_id = $2
       LIMIT 1`,
      [candidateId, userId],
    );
    return result.rows.length > 0;
  }
}
