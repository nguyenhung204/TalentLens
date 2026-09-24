import { apiJson, apiRequest } from '@/lib/api-client';
import { listCampaigns } from '@/features/campaigns/api';
import type {
  AggregatedCandidate,
  CandidateCvUploadInput,
  CampaignCandidate,
  CandidateCvUploadTarget,
  CreateCampaignCandidateInput,
  GenerateCandidateInviteInput,
  GeneratedCandidateInvite,
  InvitationEmailDraft,
} from './types';

export const candidateKeys = {
  all: ['candidates'] as const,
  list: (orgId: string) => ['candidates', 'list', orgId] as const,
};

function campaignPath(campaignId: string): string {
  return `/campaigns/${encodeURIComponent(campaignId)}`;
}

function candidatePath(campaignId: string, candidateId: string): string {
  return `${campaignPath(campaignId)}/candidates/${encodeURIComponent(candidateId)}`;
}

function normalizeCampaignCandidate(
  candidate: CampaignCandidate,
): CampaignCandidate {
  return {
    ...candidate,
    // API status enums are uppercase; the UI has always used lowercase names.
    // Normalize once at the boundary so every HR surface agrees.
    status: candidate.status.trim().toLowerCase(),
    phone: candidate.phone ?? null,
    invite_id: candidate.invite_id ?? null,
    invite_token: candidate.invite_token ?? null,
    invite_status: candidate.invite_status ?? null,
    invite_expires_at: candidate.invite_expires_at ?? null,
    session_id: candidate.session_id ?? null,
    cv_document_id: candidate.cv_document_id ?? null,
    cv_filename: candidate.cv_filename ?? null,
  };
}

export async function listCampaignCandidates(
  campaignId: string,
): Promise<CampaignCandidate[]> {
  const candidates = await apiJson<CampaignCandidate[]>(
    `${campaignPath(campaignId)}/candidates`,
    undefined,
    'Failed to load candidates',
  );
  return candidates.map(normalizeCampaignCandidate);
}

export async function listAggregatedCandidates(
  organizationId: string,
): Promise<AggregatedCandidate[]> {
  const campaignsResponse = await listCampaigns(organizationId);
  const items = Array.isArray(campaignsResponse)
    ? campaignsResponse
    : (campaignsResponse?.items ?? []);
  const candidateLists = await Promise.all(
    items.map(async (campaign) => {
      try {
        const candidates = await listCampaignCandidates(campaign.id);
        return candidates.map((candidate) => ({
          ...candidate,
          key: `${campaign.id}:${candidate.candidate_id}`,
          campaign_id: campaign.id,
          campaign_title: campaign.title,
          campaign_status: campaign.status,
          campaign_expires_at: campaign.expires_at,
        }));
      } catch {
        // An inaccessible campaign must not hide candidates from other campaigns.
        return [];
      }
    }),
  );
  return candidateLists.flat();
}

export function removeCampaignCandidate(
  campaignId: string,
  candidateId: string,
): Promise<Response> {
  return apiRequest(
    candidatePath(campaignId, candidateId),
    { method: 'DELETE' },
    'Failed to remove candidate',
  );
}

export function createCampaignCandidate(
  campaignId: string,
  input: CreateCampaignCandidateInput,
): Promise<CampaignCandidate> {
  return apiJson(
    `${campaignPath(campaignId)}/candidates`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, phone: input.phone || undefined }),
    },
    'Failed to add candidate',
  );
}

export async function generateCandidateInvite(
  input: GenerateCandidateInviteInput,
): Promise<GeneratedCandidateInvite> {
  const invite = await apiJson<{ id: string; invite_url: string }>(
    '/invites/prepare',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        campaign_id: input.campaignId,
        candidate_id: input.candidateId,
        expires_at: input.expiresAt ?? undefined,
      }),
    },
    'Failed to generate invite',
  );
  return { candidateId: input.candidateId, inviteId: invite.id, inviteUrl: invite.invite_url };
}

export function getInvitationEmailDrafts(inviteId: string): Promise<{ drafts: InvitationEmailDraft[] }> {
  return apiJson(`/invites/${encodeURIComponent(inviteId)}/email-drafts`, { method: 'POST' }, 'Failed to generate email drafts');
}

export function sendInvitationEmail(inviteId: string, input: InvitationEmailDraft): Promise<unknown> {
  return apiJson(
    `/invites/${encodeURIComponent(inviteId)}/send`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) },
    'Failed to queue invitation email',
  );
}

export function revokeCandidateInvite(token: string): Promise<unknown> {
  return apiJson(
    `/invites/${encodeURIComponent(token)}/revoke`,
    { method: 'POST' },
    'Failed to revoke invitation',
  );
}

export async function uploadCampaignCandidateCv({
  campaignId,
  candidateId,
  file,
}: CandidateCvUploadInput): Promise<unknown> {
  const target = await apiJson<CandidateCvUploadTarget>(
    `${candidatePath(campaignId, candidateId)}/cv/upload-url`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: file.name, file_size: file.size }),
    },
    'Failed to get upload URL',
  );

  const upload = await fetch(target.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/pdf' },
    body: file,
  });
  if (!upload.ok) {
    throw new Error(`CV upload failed (${upload.status})`);
  }

  return apiJson(
    `${candidatePath(campaignId, candidateId)}/cv/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file_id: target.file_id,
        file_size: file.size,
        original_filename: file.name,
      }),
    },
    'Failed to confirm CV upload',
  );
}

export function deleteCampaignCandidateCv(
  campaignId: string,
  candidateId: string,
): Promise<Response> {
  return apiRequest(
    `${candidatePath(campaignId, candidateId)}/cv`,
    { method: 'DELETE' },
    'Failed to delete CV',
  );
}
