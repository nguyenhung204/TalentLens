'use client';

import { useCallback, useEffect } from 'react';
import { useOrgStore } from '@/stores/org-store';
import { useHrCandidateCount, useHrCandidatesQuery } from '@/features/hr-views/queries';
import { settledTotalPages, usePageClamp, useListUrlState } from '@/hooks/use-list-url-state';
import { CANDIDATE_SORTS, FILTER_KEYS, candidateQuery } from '@/lib/hr-list-params';

/**
 * URL state + `/hr/candidates` page for the invitations screen. `highlight`
 * (from "Sang Lời mời") stays on the URL; the row is scrolled into view.
 */
export function useInvitationsList(highlight: string | null) {
  const { currentOrgId } = useOrgStore();
  const { state, set } = useListUrlState({ defaultView: 'group', sorts: CANDIDATE_SORTS });
  const query = useHrCandidatesQuery(currentOrgId, candidateQuery(state), { enabled: state.view === 'list' });
  usePageClamp(state.page, state.view === 'list' ? settledTotalPages(query) : undefined, set);
  // Same number as the dashboard card (invariant I3), from the list total.
  const expiringCount = useHrCandidateCount(currentOrgId, { campaign_id: state.campaign || undefined, invite: 'expiring' });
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
    expiringCount,
  };
}
