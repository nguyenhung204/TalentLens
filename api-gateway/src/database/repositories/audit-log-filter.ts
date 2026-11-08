import type { AdminAuditSearch } from './audit-log.repository';

/** Filter part of the admin audit browse (shared by cursor and page modes). */
export type AdminAuditFilter = Omit<AdminAuditSearch, 'cursor' | 'limit'>;

export const AUDIT_COLUMNS = `a.id, a.created_at,
  to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
  a.actor_user_id, u.email AS actor_email,
  a.action, a.entity_type, a.entity_id, a.organization_id, a.payload`;

/** Shared WHERE builder of the admin audit browse (cursor and page modes). */
export function auditWhere(filter: AdminAuditFilter): {
  where: string[];
  values: unknown[];
} {
  const where: string[] = [];
  const values: unknown[] = [];
  const add = (clause: (p: string) => string, value: unknown) => {
    values.push(value);
    where.push(clause(`$${values.length}`));
  };
  if (filter.actorUserId) {
    add((p) => `a.actor_user_id = ${p}::uuid`, filter.actorUserId);
  } else if (filter.actorEmailPattern) {
    add((p) => `u.email ILIKE ${p}`, filter.actorEmailPattern);
  }
  if (filter.actionPattern)
    add((p) => `a.action ILIKE ${p}`, filter.actionPattern);
  if (filter.entityType) add((p) => `a.entity_type = ${p}`, filter.entityType);
  if (filter.entityId) add((p) => `a.entity_id = ${p}::uuid`, filter.entityId);
  if (filter.from) add((p) => `a.created_at >= ${p}::timestamptz`, filter.from);
  if (filter.to) add((p) => `a.created_at < ${p}::timestamptz`, filter.to);
  return { where, values };
}
