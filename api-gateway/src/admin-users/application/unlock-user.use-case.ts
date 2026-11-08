import { Injectable } from '@nestjs/common';
import { AdminUserRepository, TransactionManager } from '../../database';
import { AdminAuditService } from '../../admin-ops/admin-audit.service';
import { TokenRevocationService } from '../../auth/token-revocation.service';
import {
  AUDIT_ENTITY_USER,
  AUDIT_USER_UNLOCK,
} from '../domain/admin-users-rules';
import { assertActorActive, lockAdminsAndTarget } from './active-admin-guard';
import { GetUserUseCase } from './get-user.use-case';
import type { AdminUserView } from './user-view';

/**
 * `POST /admin/users/:id/unlock` (E13). Runs under the same active-admin
 * lock as lock/roles so the actor is re-checked (a just-locked admin cannot
 * unlock themselves with a surviving token). The revocation marker keeps
 * rejecting tokens issued before the lock, but its +5 s skew margin is
 * pulled back to "now" so a login right after the unlock works.
 */
@Injectable()
export class UnlockUserUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly users: AdminUserRepository,
    private readonly audit: AdminAuditService,
    private readonly getUser: GetUserUseCase,
    private readonly revocation: TokenRevocationService,
  ) {}

  async execute(
    actorId: string,
    userId: string,
  ): Promise<{ user: AdminUserView }> {
    const unlocked = await this.tx.execute(async (client) => {
      const { activeAdmins, target } = await lockAdminsAndTarget(
        this.users,
        client,
        userId,
      );
      if (!target.disabled_at) return false;
      assertActorActive(activeAdmins, actorId);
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
      return true;
    });
    if (unlocked) await this.revocation.releaseLockSkew(userId);
    return { user: await this.getUser.execute(userId) };
  }
}
