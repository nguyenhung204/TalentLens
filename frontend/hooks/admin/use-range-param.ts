'use client';

import { useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  DEFAULT_TREND_RANGE,
  isTrendRange,
  type TrendRange,
} from '@/features/admin/trend-types';

/** `?range=` of a monitoring page (invalid or missing → 7d); writes with router.replace. */
export function useRangeParam(): [TrendRange, (next: TrendRange) => void] {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const raw = searchParams?.get('range');
  const range = isTrendRange(raw) ? raw : DEFAULT_TREND_RANGE;

  const setRange = useCallback(
    (next: TrendRange) => {
      const params = new URLSearchParams(searchParams?.toString() ?? '');
      params.set('range', next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );
  return [range, setRange];
}
