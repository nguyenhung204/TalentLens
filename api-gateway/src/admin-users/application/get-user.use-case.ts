import { Injectable, NotFoundException } from '@nestjs/common';
import { AdminUserRepository } from '../../database';
import { AdminUserView, toAdminUserView } from './user-view';

/** `GET /admin/users/:id` (E10). */
@Injectable()
export class GetUserUseCase {
  constructor(private readonly users: AdminUserRepository) {}

  async execute(userId: string): Promise<AdminUserView> {
    const row = await this.users.findView(userId);
    if (!row) throw new NotFoundException('User not found');
    return toAdminUserView(row);
  }
}
