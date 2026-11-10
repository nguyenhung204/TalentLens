export type { Paginated } from './types';

export const USER_ROLE_FILTERS = ['admin', 'recruiter', 'candidate'] as const;
export const USER_STATUS_FILTERS = ['active', 'disabled'] as const;
export type UserRoleFilter = (typeof USER_ROLE_FILTERS)[number];
export type UserStatusFilter = (typeof USER_STATUS_FILTERS)[number];

export const LOCK_REASON_MIN = 3;
export const LOCK_REASON_MAX = 500;

/** `GET /admin/users` row (E9) and `GET /admin/users/:id` (E10). */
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

export interface AdminUserQuery {
  q?: string;
  role?: UserRoleFilter;
  status?: UserStatusFilter;
  page: number;
  pageSize: number;
}

export interface RoleChange {
  admin: boolean;
  recruiter: boolean;
}

export type SessionRevocation = 'done' | 'deferred';

/** Business error codes of the admin console API (mapped to i18n). */
export type AdminErrorCode =
  | 'SELF_TARGET'
  | 'LAST_ADMIN'
  | 'NO_ROLES'
  | 'NOT_FAILED'
  | 'INVALID_LIMIT'
  | 'PAGE_TOO_DEEP'
  | 'QUERY_TIMEOUT'
  | 'TREND_TIMEOUT'
  | 'TREND_UNAVAILABLE';

/** `/admin/organizations` row (E14/E15). */
export interface AdminOrganizationView {
  id: string;
  name: string;
  slug: string;
  emailDomain: string | null;
  createdAt: string;
  memberCount: number;
  campaignCount: number;
  sessionCount: number;
  lastSessionAt: string | null;
}

/** `/admin/organizations/:id/members` row (E16). */
export interface AdminOrganizationMember {
  userId: string;
  email: string;
  fullName: string | null;
  orgRole: string;
  roles: string[];
  disabledAt: string | null;
  lastLoginAt: string | null;
  joinedAt: string;
}
