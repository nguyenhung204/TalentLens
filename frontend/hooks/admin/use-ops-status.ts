'use client';

import { useQuery } from '@tanstack/react-query';
import { getOpsStatus } from '@/features/admin/api';

export const OPS_STATUS_KEY = ['admin', 'ops-status'] as const;
export const OPS_STATUS_REFRESH_MS = 15_000;

/**
 * The one ops snapshot query every monitor page shares: react-query dedupes
 * it across pages and tabs of the SPA, and it never polls a hidden tab.
 */
export function useOpsStatus() {
  return useQuery({
    queryKey: OPS_STATUS_KEY,
    queryFn: getOpsStatus,
    staleTime: OPS_STATUS_REFRESH_MS,
    refetchInterval: OPS_STATUS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}
