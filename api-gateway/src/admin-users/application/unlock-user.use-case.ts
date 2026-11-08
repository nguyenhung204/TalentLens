import { Injectable, NotFoundException } from '@nestjs/common';
import { AdminUserRepository, TransactionManager } from '../../database';
import { AdminAuditService } from '../../admin-ops/admin-audit.service';
import {
  AUDIT_ENTITY_USER,
  AUDIT_USER_UNLOCK,
} from '../domain/admin-users-rules';
import { GetUserUseCase } from './get-user.use-case';
import type { AdminUserView } from './user-view';

/**
 * `POST /admin/users/:id/unlock` (E13). Unlocking only adds an active
 * account, so it needs no active-admin lock. The revocation marker is left
 * in place: it only rejects tokens issued before the lock.
 */
@Injectable()
export class UnlockUserUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly users: AdminUserRepository,
    private readonly audit: AdminAuditService,
    private readonly getUser: GetUserUseCase,
  ) {}

  async execute(
    actorId: string,
    userId: string,
  ): Promise<{ user: AdminUserView }> {
    await this.tx.execute(async (client) => {
      const target = await this.users.findForUpdate(client, userId);
      if (!target) throw new NotFoundException('User not found');
      if (!target.disabled_at) return;
      await this.users.setDisabled(client, userId, null);
      await this.audit.record(
        {
          actorUserId: actorId,
          action: AUDIT_USER_UNLOCK,
          entityType: AUDIT_ENTITY_USER,
          entityId: userId,
        },
        client,
      );
    });
    return { user: await this.getUser.execute(userId) };
  }
}
