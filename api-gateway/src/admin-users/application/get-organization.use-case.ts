import { Injectable, NotFoundException } from '@nestjs/common';
import { AdminOrganizationRepository } from '../../database';
import { AdminOrganizationView, toOrganizationView } from './organization-view';

/** `GET /admin/organizations/:id` (E15). */
@Injectable()
export class GetOrganizationUseCase {
  constructor(private readonly orgs: AdminOrganizationRepository) {}

  async execute(orgId: string): Promise<AdminOrganizationView> {
    const row = await this.orgs.findView(orgId);
    if (!row) throw new NotFoundException('Organization not found');
    return toOrganizationView(row);
  }
}
