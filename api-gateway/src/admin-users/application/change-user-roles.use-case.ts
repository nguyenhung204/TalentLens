import { BadRequestException, Injectable } from '@nestjs/common';
import { AdminUserRepository, TransactionManager } from '../../database';
import { adminError } from '../../admin-ops/admin-errors';
import { AdminAuditService } from '../../admin-ops/admin-audit.service';
import {
  SessionRevocation,
  TokenRevocationService,
} from '../../auth/token-revocation.service';
import {
  AUDIT_ENTITY_USER,
  AUDIT_USER_ROLES,
} from '../domain/admin-users-rules';
import {
  applyRoleChange,
  isAdmin,
  RoleChange,
  sameRoles,
} from '../domain/role-change';
import {
  assertActorActive,
  assertNotLastAdmin,
  assertNotSelf,
  lockAdminsAndTarget,
} from './active-admin-guard';
import { GetUserUseCase } from './get-user.use-case';
import type { AdminUserView } from './user-view';

/**
 * `PUT /admin/users/:id/roles` (E11, flow §4.2). Grants or removes only
 * `admin`/`recruiter`; the change and its audit row commit together. Then
 * the user's current access tokens are revoked (refresh kept), so their next
 * request refreshes into a token carrying the new roles (I6).
 */
@Injectable()
export class ChangeUserRolesUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly users: AdminUserRepository,
    private readonly audit: AdminAuditService,
    private readonly revocation: TokenRevocationService,
    private readonly getUser: GetUserUseCase,
  ) {}

  async execute(
    actorId: string,
    userId: string,
    change: RoleChange,
  ): Promise<{ user: AdminUserView; sessionRevocation?: SessionRevocation }> {
    if (!change.admin) assertNotSelf(actorId, userId);

    const changed = await this.tx.execute(async (client) => {
      const { activeAdmins, target } = await lockAdminsAndTarget(
        this.users,
        client,
        userId,
      );
      const after = applyRoleChange(target.roles, change);
      if (sameRoles(after, target.roles)) return false;
      // I5 (job 006): a user always keeps at least one role.
      if (after.length === 0) {
        throw adminError(
          BadRequestException,
          'NO_ROLES',
          'At least one role is required',
        );
      }
      if (isAdmin(target.roles) && !isAdmin(after)) {
        assertNotLastAdmin(activeAdmins, target.id);
      }
      assertActorActive(activeAdmins, actorId);
      await this.users.setRoles(client, userId, after);
      await this.audit.record(
        {
          actorUserId: actorId,
          action: AUDIT_USER_ROLES,
          entityType: AUDIT_ENTITY_USER,
          entityId: userId,
          payload: { before: target.roles, after },
        },
        client,
      );
      return true;
    });

    const sessionRevocation = changed
      ? await this.revocation.revoke(userId, { lock: false })
      : undefined;
    return { user: await this.getUser.execute(userId), sessionRevocation };
  }
}
