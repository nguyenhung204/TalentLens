'use client';

import { useListUrlState } from '@/hooks/use-list-url-state';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import { useHrStatsQuery } from '@/features/hr-views/queries';

/** Polling interval while the tab is visible (react-query pauses in background tabs). */
export const DASHBOARD_REFRESH_MS = 60_000;

/**
 * Dashboard data: one `GET /hr/stats` for every block, scoped by `?campaign=`
 * on the URL. The campaign list only feeds the picker and the empty state.
 */
export function useHrDashboard(orgId: string | null | undefined) {
  const { state, set } = useListUrlState();
  const campaignId = state.campaign;
  const statsQuery = useHrStatsQuery(orgId, campaignId, { refetchInterval: DASHBOARD_REFRESH_MS });
  const campaignsQuery = useCampaignsQuery(orgId);

  return {
    campaignId,
    setCampaign: (next: string) => set({ campaign: next || null }, { resetPage: false }),
    statsQuery,
    stats: statsQuery.data,
    /** The org has no campaign at all: show the "create a campaign" empty state. */
    noCampaigns: campaignsQuery.isSuccess && (campaignsQuery.data?.items.length ?? 0) === 0,
  };
}
