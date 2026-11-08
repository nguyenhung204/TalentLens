'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  getAdminOrganization,
  listAdminOrganizationMembers,
  listAdminOrganizations,
} from '@/features/admin/orgs-api';
import { ApiRequestError } from '@/lib/api-client';

const KEY = ['admin', 'organizations'] as const;

/** Server-paged organizations (keeps the previous page while the next one loads). */
export function useAdminOrganizations(query: { q?: string; page: number; pageSize: number }) {
  return useQuery({
    queryKey: [...KEY, query.q ?? '', query.page, query.pageSize],
    queryFn: () => listAdminOrganizations(query),
    placeholderData: keepPreviousData,
  });
}

/** 404 (unknown org) or 400 (id is not a UUID): retrying cannot help. */
export function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiRequestError && (error.status === 404 || error.status === 400);
}

const retryUnlessNotFound = (failureCount: number, error: unknown) =>
  !isNotFoundError(error) && failureCount < 3;

export function useAdminOrganization(id: string) {
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    queryFn: () => getAdminOrganization(id),
    enabled: Boolean(id),
    retry: retryUnlessNotFound,
  });
}

export function useAdminOrganizationMembers(id: string, query: { page: number; pageSize: number }) {
  return useQuery({
    queryKey: [...KEY, 'members', id, query.page, query.pageSize],
    queryFn: () => listAdminOrganizationMembers(id, query),
    placeholderData: keepPreviousData,
    enabled: Boolean(id),
    retry: retryUnlessNotFound,
  });
}
