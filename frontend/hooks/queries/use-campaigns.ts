'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-client';

export interface Campaign {
  id: string;
  title: string;
  status: string;
  expires_at: string | null;
  language_preference: string;
}

export const campaignKeys = {
  all: ['campaigns'] as const,
  list: (orgId: string) => ['campaigns', 'list', orgId] as const,
};

async function fetchCampaigns(orgId: string): Promise<Campaign[]> {
  const res = await apiFetch(`/campaigns?organization_id=${orgId}`);
  if (!res.ok) throw new Error('Failed to load campaigns');
  return res.json();
}

/** List campaigns for an org. Disabled until an org is selected. */
export function useCampaignsQuery(orgId: string | null | undefined) {
  return useQuery({
    queryKey: campaignKeys.list(orgId ?? ''),
    queryFn: () => fetchCampaigns(orgId as string),
    enabled: Boolean(orgId),
  });
}

/** Delete a campaign and refresh the list for its org. */
export function useDeleteCampaignMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (campaignId: string) => {
      const res = await apiFetch(`/campaigns/${campaignId}`, { method: 'DELETE' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const message = Array.isArray(body.message)
          ? body.message.join(', ')
          : body.message;
        throw new Error(message || 'Failed to delete campaign');
      }
      return campaignId;
    },
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({ queryKey: campaignKeys.list(orgId) });
      }
    },
  });
}
