import { Injectable } from '@nestjs/common';
import { CampaignRepository, HrMailQueryRepository } from '../../database';
import type { HrMailRow } from '../../database/types/hr-views.types';
import { assertOrgMember } from '../../campaigns/application/scoped-campaign';
import {
  clampPage,
  normalizeQuery,
  parseMailStatus,
  toPaged,
  type Paged,
} from '../domain/list-filter';
import type { HrMailCommand } from '../interfaces';

/** One page of the organization's mail history (GET /hr/mail). */
@Injectable()
export class ListHrMailUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly mail: HrMailQueryRepository,
  ) {}

  async execute(command: HrMailCommand): Promise<Paged<HrMailRow>> {
    await assertOrgMember(
      this.campaigns,
      command.userId,
      command.organizationId,
    );
    const page = clampPage(command.page, command.pageSize);
    const { items, total } = await this.mail.listPage(
      {
        organizationId: command.organizationId,
        campaignId: command.campaignId ?? null,
        q: normalizeQuery(command.q),
        status: parseMailStatus(command.status),
      },
      page,
    );
    return toPaged(items, total, page);
  }
}
