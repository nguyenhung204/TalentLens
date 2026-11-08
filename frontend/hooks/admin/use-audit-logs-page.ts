'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { listAuditLogsPage } from '@/features/admin/api';
import type { AuditLogPageQuery } from '@/features/admin/types';

/** Numbered pages of the audit log (server caps the depth at 10 000 rows). */
export function useAuditLogsPage(query: AuditLogPageQuery) {
  return useQuery({
    queryKey: ['admin', 'audit-logs', query],
    queryFn: () => listAuditLogsPage(query),
    placeholderData: keepPreviousData,
  });
}
