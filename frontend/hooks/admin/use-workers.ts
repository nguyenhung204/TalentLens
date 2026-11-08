'use client';

import { useQuery } from '@tanstack/react-query';
import { listWorkers } from '@/features/admin/workers-api';

export function useWorkers() {
  return useQuery({
    queryKey: ['admin', 'workers'],
    queryFn: listWorkers,
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
}
