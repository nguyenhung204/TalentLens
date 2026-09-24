'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deleteCampaign, listCampaigns, publishCampaign } from './api';
import { candidateKeys } from '@/features/candidates/api';
import type { CampaignSummary } from './types';

export type Campaign = CampaignSummary;

export const campaignKeys = {
  all: ['campaigns'] as const,
  list: (organizationId: string, page: number, pageSize: number) => ['campaigns', 'list', organizationId, page, pageSize] as const,
};

/** List campaigns for an organization. Disabled until one is selected. */
export function useCampaignsQuery(
  organizationId: string | null | undefined,
  page: number = 1,
  pageSize: number = 10,
) {
  return useQuery({
    queryKey: campaignKeys.list(organizationId ?? '', page, pageSize),
    queryFn: () => listCampaigns(organizationId as string, page, pageSize),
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
          queryKey: campaignKeys.all,
        });
      }
    },
  });
}

/** Publish a campaign and invalidate both campaigns list and candidates list. */
export function usePublishCampaignMutation(
  organizationId: string | null | undefined,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (campaignId: string) => {
      await publishCampaign(campaignId);
      return campaignId;
    },
    onSuccess: (campaignId) => {
      if (organizationId) {
        // Invalidate campaigns list so the published status updates
        void queryClient.invalidateQueries({
          queryKey: campaignKeys.list(organizationId, 1, 10),
        });
        // Invalidate candidates list so Generate Link eligibility updates
        void queryClient.invalidateQueries({
          queryKey: candidateKeys.list(organizationId),
        });
      }
    },
  });
}
