'use client';

import { useQuery } from '@tanstack/react-query';
import { getTrend } from '@/features/admin/trends-api';
import type { TrendMetric, TrendRange } from '@/features/admin/trend-types';

/** Trends move slowly: the server caches 60 s, the client refetches every 5 min. */
export const TREND_STALE_MS = 60_000;
export const TREND_REFRESH_MS = 5 * 60_000;

export function useTrend(metric: TrendMetric, range: TrendRange) {
  return useQuery({
    queryKey: ['admin', 'trend', metric, range],
    queryFn: () => getTrend(metric, range),
    staleTime: TREND_STALE_MS,
    refetchInterval: TREND_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}
