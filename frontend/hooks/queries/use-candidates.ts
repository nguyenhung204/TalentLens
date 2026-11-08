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
import { hrKeys } from '@/features/hr-views/queries';
import type {
  AddCandidateInput,
  AggregatedCandidate,
  CandidateCvUploadInput,
  GenerateCandidateInviteInput,
} from '@/features/candidates/types';

/** The (campaign, candidate) pair a row mutation acts on. */
type CandidateRef = Pick<AggregatedCandidate, 'campaign_id' | 'candidate_id'>;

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
  void queryClient.invalidateQueries({ queryKey: hrKeys.all });
}

/** Remove a candidate from a campaign and refresh the aggregated list. */
export function useRemoveCandidateMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (row: CandidateRef) => {
      await removeCampaignCandidate(row.campaign_id, row.candidate_id);
      return row.candidate_id;
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useAddCandidateMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ campaignId, email, full_name, phone }: AddCandidateInput) =>
      createCampaignCandidate(campaignId, { email, full_name, phone }),
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useGenerateInviteMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: GenerateCandidateInviteInput) => generateCandidateInvite(input),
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
    mutationFn: (input: CandidateCvUploadInput) => uploadCampaignCandidateCv(input),
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useDeleteCandidateCvMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (row: CandidateRef) => {
      await deleteCampaignCandidateCv(row.campaign_id, row.candidate_id);
      return row.candidate_id;
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}
