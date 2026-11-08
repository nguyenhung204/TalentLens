import { Injectable } from '@nestjs/common';
import { AdminOrganizationRepository } from '../../database';
import {
  Paginated,
  resolveAdminPage,
  toPaginated,
} from '../../admin-ops/domain/page';
import { GetOrganizationUseCase } from './get-organization.use-case';
import { AdminOrganizationMemberView, toMemberView } from './organization-view';

/** `GET /admin/organizations/:id/members` (E16): 404 for an unknown organization. */
@Injectable()
export class ListOrganizationMembersUseCase {
  constructor(
    private readonly orgs: AdminOrganizationRepository,
    private readonly getOrganization: GetOrganizationUseCase,
  ) {}

  async execute(
    orgId: string,
    query: { page?: number; pageSize?: number },
  ): Promise<Paginated<AdminOrganizationMemberView>> {
    await this.getOrganization.execute(orgId);
    const { page, pageSize, offset } = resolveAdminPage(query);
    const { rows, total } = await this.orgs.listMembers(orgId, {
      limit: pageSize,
      offset,
    });
    return toPaginated(rows.map(toMemberView), total, page, pageSize);
  }
}
