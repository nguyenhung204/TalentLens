'use client';

import { useCallback, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  applyUrlPatch,
  parseListUrl,
  type ListUrlState,
  type ParseOptions,
  type UrlPatch,
} from '@/lib/hr-list-params';

export interface SetUrlOptions {
  /** Go back to page 1 (default true). */
  resetPage?: boolean;
  /** Replace the history entry instead of pushing one (typing, clamping). */
  replace?: boolean;
}

/**
 * List state that lives in the URL, so Back/forward and shared links restore
 * the same filters and page. Callers must sit under a <Suspense> boundary
 * (useSearchParams).
 */
export function useListUrlState(options: ParseOptions = {}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = searchParams.toString();
  const { defaultView, sorts } = options;

  const state: ListUrlState = useMemo(
    () => parseListUrl(new URLSearchParams(raw), { defaultView, sorts }),
    [raw, defaultView, sorts],
  );

  const set = useCallback(
    (patch: UrlPatch, { resetPage = true, replace = false }: SetUrlOptions = {}) => {
      const next = applyUrlPatch(raw, patch, resetPage);
      if (next === raw) return;
      const href = next ? `${pathname}?${next}` : pathname;
      if (replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    },
    [raw, pathname, router],
  );

  return { state, set, raw: searchParams };
}

/**
 * `totalPages` of the page the URL asks for, or undefined while react-query
 * still shows the previous filter's page as a placeholder (clamping on that
 * would send Back to the wrong page).
 */
export function settledTotalPages(query: {
  data?: { totalPages: number };
  isPlaceholderData: boolean;
}): number | undefined {
  return query.isPlaceholderData ? undefined : query.data?.totalPages;
}

/**
 * When the data shrinks under the current page (rows removed, filter changed
 * elsewhere), jump to the last page that exists instead of an empty table.
 */
export function usePageClamp(
  page: number,
  totalPages: number | undefined,
  set: (patch: UrlPatch, options?: SetUrlOptions) => void,
) {
  useEffect(() => {
    if (totalPages !== undefined && totalPages > 0 && page > totalPages) {
      set({ page: totalPages }, { replace: true, resetPage: false });
    }
  }, [page, totalPages, set]);
}
