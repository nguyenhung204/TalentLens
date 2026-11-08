import { adminJson } from './admin-request';
import type {
  AdminUserQuery,
  AdminUserView,
  Paginated,
  RoleChange,
  SessionRevocation,
} from './users-types';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function search(params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

const userPath = (id: string) => `/admin/users/${encodeURIComponent(id)}`;

export function listAdminUsers(q: AdminUserQuery): Promise<Paginated<AdminUserView>> {
  return adminJson(`/admin/users${search({ ...q })}`, undefined, 'Không tải được danh sách người dùng');
}

export function getAdminUser(id: string): Promise<AdminUserView> {
  return adminJson(userPath(id), undefined, 'Không tải được người dùng');
}

export function changeUserRoles(
  id: string,
  change: RoleChange,
): Promise<{ user: AdminUserView; sessionRevocation?: SessionRevocation }> {
  return adminJson(
    `${userPath(id)}/roles`,
    { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(change) },
    'Đổi quyền thất bại',
  );
}

export function lockUser(
  id: string,
  reason: string,
): Promise<{ user: AdminUserView; sessionRevocation: SessionRevocation }> {
  return adminJson(
    `${userPath(id)}/lock`,
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ reason }) },
    'Khóa tài khoản thất bại',
  );
}

export function unlockUser(id: string): Promise<{ user: AdminUserView }> {
  return adminJson(`${userPath(id)}/unlock`, { method: 'POST' }, 'Mở khóa thất bại');
}
