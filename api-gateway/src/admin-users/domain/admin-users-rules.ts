/**
 * Audit actions written by the users console. Keep each dotted literal on a
 * line of its own: the contract scanner treats dotted literals next to
 * messaging words as topic names.
 */
export const AUDIT_USER_LOCK = 'admin_user.lock';
export const AUDIT_USER_UNLOCK = 'admin_user.unlock';
export const AUDIT_USER_ROLES = 'admin_user.roles_change';
export const AUDIT_ENTITY_USER = 'user';

export const LOCK_REASON_MIN = 3;
export const LOCK_REASON_MAX = 500;
export const SEARCH_MAX = 100;

/** `q` → `%q%` ILIKE pattern with `%`, `_` and `\` escaped; blank → undefined. */
export function containsPattern(q: string | undefined): string | undefined {
  const text = q?.trim();
  if (!text) return undefined;
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}
