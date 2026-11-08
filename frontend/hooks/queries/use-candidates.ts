'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  createCampaignCandidate,
  deleteCampaignCandidateCv,
  generateCandidateInvite,
  removeCampaignCandidate,
  revokeCandidateInvite,
  uploadCampaignCandidateCv,
} from '@/features/candidates/api';
import { hrKeys } from '@/features/hr-views/queries';
import type {
  AddCandidateInput,
  CandidateCvUploadInput,
  GenerateCandidateInviteInput,
} from '@/features/candidates/types';

/** The (campaign, candidate) pair a row mutation acts on. */
type CandidateRef = { campaign_id: string; candidate_id: string };

export const candidateKeys = {
  all: ['candidates'] as const,
  list: (orgId: string) => ['candidates', 'list', orgId] as const,
};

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
