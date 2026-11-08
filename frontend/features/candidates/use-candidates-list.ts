'use client';

import { useCallback } from 'react';
import { useOrgStore } from '@/stores/org-store';
import { useHrCandidatesQuery } from '@/features/hr-views/queries';
import { settledTotalPages, usePageClamp, useListUrlState } from '@/hooks/use-list-url-state';
import { CANDIDATE_SORTS, FILTER_KEYS, candidateQuery } from '@/lib/hr-list-params';

/** URL state + `/hr/candidates` page for the candidates screen (grouped by default). */
export function useCandidatesList() {
  const { currentOrgId } = useOrgStore();
  const { state, set } = useListUrlState({ defaultView: 'group', sorts: CANDIDATE_SORTS });
  const query = useHrCandidatesQuery(currentOrgId, candidateQuery(state), { enabled: state.view === 'list' });
  usePageClamp(state.page, state.view === 'list' ? settledTotalPages(query) : undefined, set);
  const clearFilters = useCallback(
    () => set(Object.fromEntries(FILTER_KEYS.map((key) => [key, null]))),
    [set],
  );
  return { orgId: currentOrgId, state, set, query, clearFilters };
}
