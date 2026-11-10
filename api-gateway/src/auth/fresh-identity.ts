import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

/** Attempts before giving up when roles keep changing under the signature. */
export const FRESH_IDENTITY_MAX_ATTEMPTS = 3;

export interface FreshIdentityState {
  roles: string[];
  disabled_at?: Date | null;
}

/**
 * Sign, then re-read the user (job 006, B6). A role change or lock that
 * commits between the caller's read and the signature is caught here: the
 * token is re-signed with the roles read *after* signing, so it never carries
 * roles older than the database at signing time. A change committing after
 * this re-read is covered by the revocation marker (Redis `TIME` > `iat_ms`).
 */
export async function signWithFreshIdentity(
  initial: { roles: string[] },
  load: () => Promise<FreshIdentityState | null>,
  sign: (roles: string[]) => string,
  onDisabled: () => never | Promise<never>,
): Promise<{ token: string; roles: string[] }> {
  let roles = initial.roles;
  for (let attempt = 0; attempt < FRESH_IDENTITY_MAX_ATTEMPTS; attempt++) {
    const token = sign(roles);
    const after = await load();
    if (!after) throw new UnauthorizedException('User not found');
    if (after.disabled_at) return onDisabled();
    if (sameRoleSet(after.roles, roles)) return { token, roles };
    roles = after.roles;
  }
  throw new ServiceUnavailableException('Session could not be issued, retry');
}

/** Order-insensitive role comparison (own copy: no cross-module import). */
function sameRoleSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((r) => right.has(r));
}
