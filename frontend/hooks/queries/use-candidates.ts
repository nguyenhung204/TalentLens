'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-client';

export interface AggregatedCandidate {
  key: string;
  campaign_id: string;
  campaign_title: string;
  candidate_id: string;
  full_name: string;
  email: string;
  status: string;
  invite_status: string | null;
  session_id: string | null;
}

export const candidateKeys = {
  all: ['candidates'] as const,
  list: (orgId: string) => ['candidates', 'list', orgId] as const,
};

async function fetchAggregatedCandidates(
  orgId: string,
): Promise<AggregatedCandidate[]> {
  const campaignsRes = await apiFetch(`/campaigns?organization_id=${orgId}`);
  if (!campaignsRes.ok) throw new Error('Failed to load campaigns');
  const campaigns: { id: string; title: string }[] = await campaignsRes.json();

  const candidateLists = await Promise.all(
    campaigns.map(async (campaign) => {
      const res = await apiFetch(`/campaigns/${campaign.id}/candidates`);
      if (!res.ok) return [];
      const candidates: {
        candidate_id: string;
        full_name: string;
        email: string;
        status: string;
        invite_status: string | null;
        session_id: string | null;
      }[] = await res.json();
      return candidates.map((c) => ({
        key: `${campaign.id}:${c.candidate_id}`,
        campaign_id: campaign.id,
        campaign_title: campaign.title,
        candidate_id: c.candidate_id,
        full_name: c.full_name,
        email: c.email,
        status: c.status,
        invite_status: c.invite_status ?? null,
        session_id: c.session_id,
      }));
    }),
  );

  return candidateLists.flat();
}

/** All candidates aggregated across the org's campaigns. */
export function useCandidatesQuery(orgId: string | null | undefined) {
  return useQuery({
    queryKey: candidateKeys.list(orgId ?? ''),
    queryFn: () => fetchAggregatedCandidates(orgId as string),
    enabled: Boolean(orgId),
  });
}

/** Remove a candidate from a campaign and refresh the aggregated list. */
export function useRemoveCandidateMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (row: AggregatedCandidate) => {
      const res = await apiFetch(
        `/campaigns/${row.campaign_id}/candidates/${row.candidate_id}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const message = Array.isArray(body.message)
          ? body.message.join(', ')
          : body.message;
        throw new Error(message || 'Failed to remove candidate');
      }
      return row.key;
    },
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({ queryKey: candidateKeys.list(orgId) });
      }
    },
  });
}
