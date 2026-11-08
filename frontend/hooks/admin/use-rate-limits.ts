'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { listRateLimits, updateRateLimit, type RateLimitPatch } from '@/features/admin/config-api';

export const RATE_LIMITS_KEY = ['admin', 'rate-limits'] as const;

export function useRateLimits() {
  return useQuery({ queryKey: RATE_LIMITS_KEY, queryFn: listRateLimits });
}

/** PATCH one row, then refetch the list (server returns the stored row). */
export function useUpdateRateLimit() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: RateLimitPatch }) => updateRateLimit(id, patch),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: RATE_LIMITS_KEY }),
  });
}
