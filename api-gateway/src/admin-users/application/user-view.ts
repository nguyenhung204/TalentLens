import type { AdminUserRow } from '../../database/repositories/admin-user.repository';

export interface AdminUserView {
  id: string;
  email: string;
  fullName: string | null;
  roles: string[];
  disabledAt: string | null;
  disabledReason: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  organizations: Array<{ id: string; name: string; role: string }>;
  organizationCount: number;
}

export function isoOrNull(value: Date | string | null): string | null {
  return value === null || value === undefined
    ? null
    : new Date(value).toISOString();
}

export function toAdminUserView(row: AdminUserRow): AdminUserView {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    roles: row.roles,
    disabledAt: isoOrNull(row.disabled_at),
    disabledReason: row.disabled_reason,
    lastLoginAt: isoOrNull(row.last_login_at),
    createdAt: new Date(row.created_at).toISOString(),
    organizations: row.organizations ?? [],
    organizationCount: Number(row.organization_count ?? 0),
  };
}
