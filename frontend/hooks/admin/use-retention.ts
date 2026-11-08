'use client';

import { useQuery } from '@tanstack/react-query';
import { getRetentionStatus } from '@/features/admin/config-api';

export function useRetentionStatus() {
  return useQuery({ queryKey: ['admin', 'retention'], queryFn: getRetentionStatus, staleTime: 60_000 });
}
