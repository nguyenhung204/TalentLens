import { Injectable } from '@nestjs/common';
import { AdminOrganizationRepository } from '../../database';
import {
  Paginated,
  resolveAdminPage,
  toPaginated,
} from '../../admin-ops/domain/page';
import { containsPattern } from '../domain/admin-users-rules';
import { AdminOrganizationView, toOrganizationView } from './organization-view';

/** `GET /admin/organizations` (E14): name/slug/domain search, counts per page row. */
@Injectable()
export class ListOrganizationsUseCase {
  constructor(private readonly orgs: AdminOrganizationRepository) {}

  async execute(query: {
    page?: number;
    pageSize?: number;
    q?: string;
  }): Promise<Paginated<AdminOrganizationView>> {
    const { page, pageSize, offset } = resolveAdminPage(query);
    const { rows, total } = await this.orgs.list(
      { pattern: containsPattern(query.q) },
      { limit: pageSize, offset },
    );
    return toPaginated(rows.map(toOrganizationView), total, page, pageSize);
  }
}
