'use client';

import { useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { getAdminUser, listAdminUsers } from '@/features/admin/users-api';
import {
  USER_ROLE_FILTERS,
  USER_STATUS_FILTERS,
  type AdminUserQuery,
  type UserRoleFilter,
  type UserStatusFilter,
} from '@/features/admin/users-types';

export const ADMIN_USERS_KEY = ['admin', 'users'] as const;

/** Server-paged user list (keeps the previous page while the next one loads). */
export function useAdminUsers(query: AdminUserQuery) {
  return useQuery({
    queryKey: [...ADMIN_USERS_KEY, query.q ?? '', query.role ?? '', query.status ?? '', query.page, query.pageSize],
    queryFn: () => listAdminUsers(query),
    placeholderData: keepPreviousData,
  });
}

export function useAdminUser(id: string | null) {
  return useQuery({
    queryKey: [...ADMIN_USERS_KEY, 'detail', id ?? ''],
    queryFn: () => getAdminUser(id as string),
    enabled: Boolean(id),
  });
}

export interface UserListParams {
  q: string;
  role: UserRoleFilter | '';
  status: UserStatusFilter | '';
  /** 1-based. */
  page: number;
}

function pick<T extends string>(raw: string | null | undefined, allowed: readonly T[]): T | '' {
  return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : '';
}

/** `?q&role&status&page` of the users page; invalid values fall back to defaults. */
export function useUserListParams(): [UserListParams, (patch: Partial<UserListParams>) => void] {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const page = Number(searchParams?.get('page'));
  const params: UserListParams = {
    q: searchParams?.get('q') ?? '',
    role: pick(searchParams?.get('role'), USER_ROLE_FILTERS),
    status: pick(searchParams?.get('status'), USER_STATUS_FILTERS),
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };

  const update = useCallback(
    (patch: Partial<UserListParams>) => {
      const next = new URLSearchParams(searchParams?.toString() ?? '');
      for (const [key, value] of Object.entries(patch)) {
        if (value === '' || value === undefined || (key === 'page' && value === 1)) next.delete(key);
        else next.set(key, String(value));
      }
      const text = next.toString();
      router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );
  return [params, update];
}
