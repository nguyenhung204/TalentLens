import type {
  AdminOrganizationMemberRow,
  AdminOrganizationRow,
} from '../../database/repositories/admin-organization.repository';
import { isoOrNull } from './user-view';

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

export interface AdminOrganizationMemberView {
  userId: string;
  email: string;
  fullName: string | null;
  orgRole: string;
  roles: string[];
  disabledAt: string | null;
  lastLoginAt: string | null;
  joinedAt: string;
}

export function toOrganizationView(
  row: AdminOrganizationRow,
): AdminOrganizationView {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    emailDomain: row.email_domain,
    createdAt: new Date(row.created_at).toISOString(),
    memberCount: Number(row.member_count ?? 0),
    campaignCount: Number(row.campaign_count ?? 0),
    sessionCount: Number(row.session_count ?? 0),
    lastSessionAt: isoOrNull(row.last_session_at),
  };
}

export function toMemberView(
  row: AdminOrganizationMemberRow,
): AdminOrganizationMemberView {
  return {
    userId: row.user_id,
    email: row.email,
    fullName: row.full_name,
    orgRole: row.org_role,
    roles: row.roles,
    disabledAt: isoOrNull(row.disabled_at),
    lastLoginAt: isoOrNull(row.last_login_at),
    joinedAt: new Date(row.joined_at).toISOString(),
  };
}
