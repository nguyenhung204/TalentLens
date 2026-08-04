'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-client';

export interface AggregatedCandidate {
  key: string;
  campaign_id: string;
  campaign_title: string;
  campaign_status: string;
  campaign_expires_at: string | null;
  candidate_id: string;
  full_name: string;
  email: string;
  phone: string | null;
  status: string;
  invite_token: string | null;
  invite_status: string | null;
  session_id: string | null;
  cv_document_id: string | null;
  cv_filename: string | null;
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
  const campaigns: {
    id: string;
    title: string;
    status: string;
    expires_at: string | null;
  }[] = await campaignsRes.json();

  const candidateLists = await Promise.all(
    campaigns.map(async (campaign) => {
      const res = await apiFetch(`/campaigns/${campaign.id}/candidates`);
      if (!res.ok) return [];
      const candidates: {
        candidate_id: string;
        full_name: string;
        email: string;
        phone: string | null;
        status: string;
        invite_token: string | null;
        invite_status: string | null;
        session_id: string | null;
        cv_document_id: string | null;
        cv_filename: string | null;
      }[] = await res.json();
      return candidates.map((c) => ({
        key: `${campaign.id}:${c.candidate_id}`,
        campaign_id: campaign.id,
        campaign_title: campaign.title,
        campaign_status: campaign.status,
        campaign_expires_at: campaign.expires_at,
        candidate_id: c.candidate_id,
        full_name: c.full_name,
        email: c.email,
        phone: c.phone ?? null,
        status: c.status,
        invite_token: c.invite_token ?? null,
        invite_status: c.invite_status ?? null,
        session_id: c.session_id,
        cv_document_id: c.cv_document_id ?? null,
        cv_filename: c.cv_filename ?? null,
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
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useAddCandidateMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      campaignId: string;
      email: string;
      full_name: string;
      phone?: string;
    }) => {
      const res = await apiFetch(`/campaigns/${input.campaignId}/candidates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: input.email,
          full_name: input.full_name,
          phone: input.phone || undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to add candidate');
      }
      return res.json();
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useGenerateInviteMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      campaignId: string;
      candidateId: string;
      expiresAt: string | null;
    }) => {
      const res = await apiFetch('/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campaign_id: input.campaignId,
          candidate_id: input.candidateId,
          expires_at: input.expiresAt ?? undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to generate invite');
      }
      const invite = await res.json();
      return {
        candidateId: input.candidateId,
        inviteUrl: invite.invite_url as string,
      };
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useUploadCandidateCvMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      campaignId: string;
      candidateId: string;
      file: File;
    }) => {
      const urlRes = await apiFetch(
        `/campaigns/${input.campaignId}/candidates/${input.candidateId}/cv/upload-url`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: input.file.name,
            file_size: input.file.size,
          }),
        },
      );
      if (!urlRes.ok) {
        const body = await urlRes.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to get upload URL');
      }
      const { upload_url, file_id } = await urlRes.json();

      const putRes = await fetch(upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/pdf' },
        body: input.file,
      });
      if (!putRes.ok) throw new Error(`CV upload failed (${putRes.status})`);

      const confirmRes = await apiFetch(
        `/campaigns/${input.campaignId}/candidates/${input.candidateId}/cv/confirm`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            file_id,
            file_size: input.file.size,
            original_filename: input.file.name,
          }),
        },
      );
      if (!confirmRes.ok) {
        const body = await confirmRes.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to confirm CV upload');
      }
      return confirmRes.json();
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}

export function useDeleteCandidateCvMutation(orgId: string | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (row: AggregatedCandidate) => {
      const res = await apiFetch(
        `/campaigns/${row.campaign_id}/candidates/${row.candidate_id}/cv`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to delete CV');
      }
      return row.key;
    },
    onSuccess: () => invalidateCandidates(queryClient, orgId),
  });
}
