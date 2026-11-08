/**
 * Role edits from the admin console (pure). Only `admin` and `recruiter`
 * are ever added or removed; `candidate` and any other role are kept as-is
 * (I7).
 */
export interface RoleChange {
  admin: boolean;
  recruiter: boolean;
}

const MANAGED = new Set(['admin', 'recruiter']);
const ORDER = ['candidate', 'recruiter', 'admin'];

function rank(role: string): number {
  const index = ORDER.indexOf(role);
  return index === -1 ? ORDER.length : index;
}

/** Stable order: candidate, recruiter, admin, then any other role alphabetically. */
export function sortRoles(roles: Iterable<string>): string[] {
  return [...new Set(roles)].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
}

export function applyRoleChange(
  current: readonly string[],
  change: RoleChange,
): string[] {
  const next = current.filter((role) => !MANAGED.has(role));
  if (change.admin) next.push('admin');
  if (change.recruiter) next.push('recruiter');
  return sortRoles(next);
}

export function sameRoles(a: readonly string[], b: readonly string[]): boolean {
  const left = sortRoles(a);
  const right = sortRoles(b);
  return (
    left.length === right.length && left.every((role, i) => role === right[i])
  );
}

export function isAdmin(roles: readonly string[]): boolean {
  return roles.includes('admin');
}
