'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deleteCampaign, listCampaigns } from './api';
import type { CampaignSummary } from './types';

export type Campaign = CampaignSummary;

export const campaignKeys = {
  all: ['campaigns'] as const,
  list: (organizationId: string) => ['campaigns', 'list', organizationId] as const,
};

/** List campaigns for an organization. Disabled until one is selected. */
export function useCampaignsQuery(
  organizationId: string | null | undefined,
) {
  return useQuery({
    queryKey: campaignKeys.list(organizationId ?? ''),
    queryFn: () => listCampaigns(organizationId as string),
    enabled: Boolean(organizationId),
  });
}

/** Delete a campaign and invalidate only its owning organization's list. */
export function useDeleteCampaignMutation(
  organizationId: string | null | undefined,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (campaignId: string) => {
      await deleteCampaign(campaignId);
      return campaignId;
    },
    onSuccess: () => {
      if (organizationId) {
        void queryClient.invalidateQueries({
          queryKey: campaignKeys.list(organizationId),
        });
      }
    },
  });
}
