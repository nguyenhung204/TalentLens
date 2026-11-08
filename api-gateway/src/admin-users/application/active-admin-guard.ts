import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type {
  AdminUserLockRow,
  AdminUserRepository,
} from '../../database/repositories/admin-user.repository';
import { adminError } from '../../admin-ops/admin-errors';
import type { TxClient } from '../../admin-ops/tx-client';

/** I3: an admin never demotes or locks their own account. */
export function assertNotSelf(actorId: string, targetId: string): void {
  if (actorId === targetId) {
    throw adminError(
      ConflictException,
      'SELF_TARGET',
      'You cannot change your own account',
    );
  }
}

/**
 * Locks the set of active admins (always first, in id order) and then the
 * target row, inside the caller's transaction. Every admin write on a user
 * goes through here, so two of them can never race the count to zero (I4).
 */
export async function lockAdminsAndTarget(
  repo: AdminUserRepository,
  client: TxClient,
  userId: string,
): Promise<{ activeAdmins: string[]; target: AdminUserLockRow }> {
  const activeAdmins = await repo.lockActiveAdmins(client);
  const target = await repo.findForUpdate(client, userId);
  if (!target) throw new NotFoundException('User not found');
  return { activeAdmins, target };
}

/**
 * The actor must still be in the locked active-admin set before any write:
 * an admin locked or demoted a moment ago (whose old token may survive a
 * deferred revocation) gets 403. Checked after the I4 checks so a lost race
 * between two admins still reports LAST_ADMIN.
 */
export function assertActorActive(
  activeAdmins: readonly string[],
  actorId: string,
): void {
  if (!activeAdmins.includes(actorId)) {
    throw new ForbiddenException('Your admin access is no longer active');
  }
}

/** I4: refuses to take the last active admin out of service. */
export function assertNotLastAdmin(
  activeAdmins: readonly string[],
  targetId: string,
): void {
  if (activeAdmins.includes(targetId) && activeAdmins.length <= 1) {
    throw adminError(
      ConflictException,
      'LAST_ADMIN',
      'At least one active admin must remain',
    );
  }
}
