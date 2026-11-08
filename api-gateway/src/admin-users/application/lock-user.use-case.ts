import { Injectable, Logger } from '@nestjs/common';
import { AdminUserRepository, TransactionManager } from '../../database';
import { AdminAuditService } from '../../admin-ops/admin-audit.service';
import { HrEventsGateway } from '../../realtime/hr-events.gateway';
import {
  SessionRevocation,
  TokenRevocationService,
} from '../../auth/token-revocation.service';
import {
  AUDIT_ENTITY_USER,
  AUDIT_USER_LOCK,
} from '../domain/admin-users-rules';
import {
  assertActorActive,
  assertNotLastAdmin,
  assertNotSelf,
  lockAdminsAndTarget,
} from './active-admin-guard';
import { GetUserUseCase } from './get-user.use-case';
import type { AdminUserView } from './user-view';

/**
 * `POST /admin/users/:id/lock` (E12, flow §4.1). Lock + audit commit in one
 * transaction under the active-admin lock; afterwards every session of the
 * user is revoked (refresh tokens, access-token marker, HR sockets).
 * Locking an already-locked user writes nothing, but re-runs the revocation
 * so a previously deferred one can still complete.
 */
@Injectable()
export class LockUserUseCase {
  private readonly logger = new Logger(LockUserUseCase.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly users: AdminUserRepository,
    private readonly audit: AdminAuditService,
    private readonly revocation: TokenRevocationService,
    private readonly getUser: GetUserUseCase,
    private readonly sockets: HrEventsGateway,
  ) {}

  async execute(
    actorId: string,
    userId: string,
    reason: string,
  ): Promise<{ user: AdminUserView; sessionRevocation: SessionRevocation }> {
    assertNotSelf(actorId, userId);
    const text = reason.trim();

    await this.tx.execute(async (client) => {
      const { activeAdmins, target } = await lockAdminsAndTarget(
        this.users,
        client,
        userId,
      );
      if (target.disabled_at) return;
      assertNotLastAdmin(activeAdmins, target.id);
      assertActorActive(activeAdmins, actorId);
      await this.users.setDisabled(client, userId, {
        by: actorId,
        reason: text,
      });
      await this.audit.record(
        {
          actorUserId: actorId,
          action: AUDIT_USER_LOCK,
          entityType: AUDIT_ENTITY_USER,
          entityId: userId,
          payload: { reason: text },
        },
        client,
      );
    });

    const sessionRevocation = await this.revocation.revoke(userId, {
      lock: true,
    });
    this.disconnect(userId);
    return { user: await this.getUser.execute(userId), sessionRevocation };
  }

  private disconnect(userId: string): void {
    try {
      this.sockets.disconnectUser(userId);
    } catch (error) {
      this.logger.warn(
        `could not disconnect HR sockets of user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
