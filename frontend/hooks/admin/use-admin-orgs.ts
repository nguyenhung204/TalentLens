'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  getAdminOrganization,
  listAdminOrganizationMembers,
  listAdminOrganizations,
} from '@/features/admin/orgs-api';

const KEY = ['admin', 'organizations'] as const;

/** Server-paged organizations (keeps the previous page while the next one loads). */
export function useAdminOrganizations(query: { q?: string; page: number; pageSize: number }) {
  return useQuery({
    queryKey: [...KEY, query.q ?? '', query.page, query.pageSize],
    queryFn: () => listAdminOrganizations(query),
    placeholderData: keepPreviousData,
  });
}

export function useAdminOrganization(id: string) {
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    queryFn: () => getAdminOrganization(id),
    enabled: Boolean(id),
  });
}

export function useAdminOrganizationMembers(id: string, query: { page: number; pageSize: number }) {
  return useQuery({
    queryKey: [...KEY, 'members', id, query.page, query.pageSize],
    queryFn: () => listAdminOrganizationMembers(id, query),
    placeholderData: keepPreviousData,
    enabled: Boolean(id),
  });
}
