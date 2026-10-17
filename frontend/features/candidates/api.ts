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

/** Page size for candidate lists — the gateway's maximum `limit`. */
export const CANDIDATE_PAGE_SIZE = 1000;
/** Safety stop for listAllCampaignCandidates (50k candidates per campaign). */
export const MAX_CANDIDATE_PAGES = 50;

export interface CandidatePageQuery {
  limit?: number;
  offset?: number;
}

/**
 * One page of a campaign's candidates. The gateway returns a plain array and
 * caps an unparameterised call at 500 rows, so callers that need every row
 * must use listAllCampaignCandidates instead.
 */
export async function listCampaignCandidatesPage(
  campaignId: string,
  { limit = CANDIDATE_PAGE_SIZE, offset = 0 }: CandidatePageQuery = {},
): Promise<CampaignCandidate[]> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  const candidates = await apiJson<CampaignCandidate[]>(
    `${campaignPath(campaignId)}/candidates?${params.toString()}`,
    undefined,
    'Failed to load candidates',
  );
  return candidates.map(normalizeCampaignCandidate);
}

/**
 * Every candidate of a campaign, read page by page until a short page. The
 * list order is stable server-side (created_at, candidate_id), so offsets do
 * not skip or repeat rows unless the list changes mid-read.
 */
export async function listAllCampaignCandidates(
  campaignId: string,
): Promise<CampaignCandidate[]> {
  const rows: CampaignCandidate[] = [];
  for (let page = 0; page < MAX_CANDIDATE_PAGES; page += 1) {
    const batch = await listCampaignCandidatesPage(campaignId, {
      limit: CANDIDATE_PAGE_SIZE,
      offset: page * CANDIDATE_PAGE_SIZE,
    });
    rows.push(...batch);
    if (batch.length < CANDIDATE_PAGE_SIZE) {
      return rows;
    }
  }
  console.warn(
    `Campaign ${campaignId}: stopped after ${MAX_CANDIDATE_PAGES} candidate pages`,
  );
  return rows;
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
        const candidates = await listAllCampaignCandidates(campaign.id);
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
