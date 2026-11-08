'use client';

import { useCallback, useEffect } from 'react';
import { useOrgStore } from '@/stores/org-store';
import { useHrCandidatesQuery, useHrStatsQuery } from '@/features/hr-views/queries';
import { usePageClamp, useListUrlState } from '@/hooks/use-list-url-state';
import { CANDIDATE_SORTS, FILTER_KEYS, candidateQuery } from '@/lib/hr-list-params';

/**
 * URL state + `/hr/candidates` page for the invitations screen. `highlight`
 * (from "Sang Lời mời") stays on the URL; the row is scrolled into view.
 */
export function useInvitationsList(highlight: string | null) {
  const { currentOrgId } = useOrgStore();
  const { state, set } = useListUrlState({ defaultView: 'group', sorts: CANDIDATE_SORTS });
  const query = useHrCandidatesQuery(currentOrgId, candidateQuery(state), { enabled: state.view === 'list' });
  usePageClamp(state.page, state.view === 'list' ? query.data?.totalPages : undefined, set);
  const stats = useHrStatsQuery(currentOrgId, state.campaign);
  const clearFilters = useCallback(
    () => set(Object.fromEntries(FILTER_KEYS.map((key) => [key, null]))),
    [set],
  );

  const rows = query.data?.items;
  useEffect(() => {
    if (!highlight || !rows?.some((r) => r.candidate_id === highlight)) return;
    document.getElementById(`invite-row-${highlight}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlight, rows]);

  return {
    state,
    set,
    query,
    clearFilters,
    expiringCount: stats.data?.todo.invites_expiring_48h,
  };
}
