import { adminJson } from './admin-request';
import type { AdminOrganizationMember, AdminOrganizationView, Paginated } from './users-types';

function search(params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

const orgPath = (id: string) => `/admin/organizations/${encodeURIComponent(id)}`;

export function listAdminOrganizations(q: {
  q?: string;
  page: number;
  pageSize: number;
}): Promise<Paginated<AdminOrganizationView>> {
  return adminJson(`/admin/organizations${search({ ...q })}`, undefined, 'Không tải được danh sách tổ chức');
}

export function getAdminOrganization(id: string): Promise<AdminOrganizationView> {
  return adminJson(orgPath(id), undefined, 'Không tải được tổ chức');
}

export function listAdminOrganizationMembers(
  id: string,
  q: { page: number; pageSize: number },
): Promise<Paginated<AdminOrganizationMember>> {
  return adminJson(`${orgPath(id)}/members${search({ ...q })}`, undefined, 'Không tải được thành viên');
}
