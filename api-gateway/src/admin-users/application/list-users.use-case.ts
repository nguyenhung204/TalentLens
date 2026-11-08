import { Injectable } from '@nestjs/common';
import { AdminUserRepository } from '../../database';
import {
  Paginated,
  resolveAdminPage,
  toPaginated,
} from '../../admin-ops/domain/page';
import { containsPattern } from '../domain/admin-users-rules';
import { AdminUserView, toAdminUserView } from './user-view';

export interface ListUsersQuery {
  page?: number;
  pageSize?: number;
  q?: string;
  role?: 'admin' | 'recruiter' | 'candidate';
  status?: 'active' | 'disabled';
}

/** `GET /admin/users` (E9): search email/name, filter by role and lock state. */
@Injectable()
export class ListUsersUseCase {
  constructor(private readonly users: AdminUserRepository) {}

  async execute(query: ListUsersQuery): Promise<Paginated<AdminUserView>> {
    const { page, pageSize, offset } = resolveAdminPage(query);
    const { rows, total } = await this.users.list(
      {
        pattern: containsPattern(query.q),
        role: query.role,
        status: query.status,
      },
      { limit: pageSize, offset },
    );
    return toPaginated(rows.map(toAdminUserView), total, page, pageSize);
  }
}
