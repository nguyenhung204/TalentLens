'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createCampaignCandidate,
  deleteCampaignCandidateCv,
  generateCandidateInvite,
  listAggregatedCandidates,
  removeCampaignCandidate,
  revokeCandidateInvite,
  uploadCampaignCandidateCv,
} from '@/features/candidates/api';
import type {
  AddCandidateInput,
  AggregatedCandidate,
  CandidateCvUploadInput,
  GenerateCandidateInviteInput,
} from '@/features/candidates/types';

export const candidateKeys = {
  all: ['candidates'] as const,
  list: (orgId: string) => ['candidates', 'list', orgId] as const,
};

/** All candidates aggregated across the org's campaigns. */
export function useCandidatesQuery(orgId: string | null | undefined) {
  return useQuery({
    queryKey: candidateKeys.list(orgId ?? ''),
    queryFn: () => listAggregatedCandidates(orgId as string),
    enabled: Boolean(orgId),
  });
}

function invalidateCandidates(
  queryClient: ReturnType<typeof useQueryClient>,
  orgId: string | null | undefined,
) {
  if (orgId) {
    void queryClient.invalidateQueries({ queryKey: candidateKeys.list(orgId) });
  }
}

/** Remove a candidate from a campaign and refresh the aggregated list. */
export function useRemoveCandidateMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (row: AggregatedCandidate) => {
      await removeCampaignCandidate(row.campaign_id, row.candidate_id);
      return row.key;
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useAddCandidateMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: AddCandidateInput) => {
      return createCampaignCandidate(input.campaignId, {
        email: input.email,
        full_name: input.full_name,
        phone: input.phone,
      });
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useGenerateInviteMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: GenerateCandidateInviteInput) => {
      return generateCandidateInvite(input);
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useRevokeInviteMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: revokeCandidateInvite,
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useUploadCandidateCvMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CandidateCvUploadInput) => {
      return uploadCampaignCandidateCv(input);
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useDeleteCandidateCvMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (row: AggregatedCandidate) => {
      await deleteCampaignCandidateCv(row.campaign_id, row.candidate_id);
      return row.key;
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}
