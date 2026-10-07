import { apiJson, apiRequest } from '@/lib/api-client';
import type {
  CampaignDetail,
  CampaignImportBatch,
  CampaignImportItem,
  CampaignImportUploadTarget,
  CampaignQuestionInput,
  CampaignQuestionResponse,
  CampaignSummary,
  CreateCampaignInput,
  CreateCampaignResult,
  UpdateCampaignImportItemInput,
  PaginatedResponse,
} from './types';

function campaignPath(campaignId: string): string {
  return `/campaigns/${encodeURIComponent(campaignId)}`;
}

function importItemPath(campaignId: string, itemId: string): string {
  return `${campaignPath(campaignId)}/cv-import/items/${encodeURIComponent(itemId)}`;
}

/** Campaign HTTP contract. Keep endpoint details out of route components. */
export function listCampaigns(
  organizationId: string,
  page?: number,
  pageSize?: number,
): Promise<PaginatedResponse<CampaignSummary>> {
  const query = new URLSearchParams({
    organization_id: organizationId,
  });
  if (page != null) query.set('page', String(page));
  if (pageSize != null) query.set('pageSize', String(pageSize));
  return apiJson(`/campaigns?${query.toString()}`, undefined, 'Failed to load campaigns');
}

export function getCampaign(campaignId: string): Promise<CampaignDetail> {
  return apiJson(campaignPath(campaignId), undefined, 'Failed to load campaign');
}

export function getCampaignJd(campaignId: string): Promise<import('./types').JobDescription> {
  return apiJson(
    `${campaignPath(campaignId)}/jd`,
    undefined,
    'Failed to load job description',
  );
}

export function updateCampaignJd(campaignId: string, payload: import('./types').UpdateJobDescriptionInput): Promise<import('./types').JobDescription> {
  return apiJson(
    `${campaignPath(campaignId)}/jd`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Failed to update job description',
  );
}

export function deleteCampaign(campaignId: string): Promise<Response> {
  return apiRequest(campaignPath(campaignId), { method: 'DELETE' }, 'Failed to delete campaign');
}

export function publishCampaign(campaignId: string): Promise<unknown> {
  return apiJson(
    `${campaignPath(campaignId)}/publish`,
    { method: 'POST' },
    'Failed to publish campaign',
  );
}

export function createCampaignWithJobDescription(
  input: CreateCampaignInput,
): Promise<CreateCampaignResult> {
  return apiJson(
    '/campaigns/with-jd',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'Failed to create campaign',
  );
}

export function listCampaignQuestions(
  campaignId: string,
): Promise<CampaignQuestionResponse[]> {
  return apiJson(
    `${campaignPath(campaignId)}/questions`,
    undefined,
    'Failed to load campaign questions',
  );
}

export function replaceCampaignQuestions(
  campaignId: string,
  questions: CampaignQuestionInput[],
): Promise<CampaignQuestionResponse[]> {
  return apiJson(
    `${campaignPath(campaignId)}/questions`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questions }),
    },
    'Failed to save questions',
  );
}

/** Recommendation payload is normalized by lib/recommend at the UI boundary. */
export function getCampaignQuestionRecommendations(
  campaignId: string,
  limit = 30,
): Promise<unknown> {
  const query = new URLSearchParams({ limit: String(limit) });
  return apiJson(
    `${campaignPath(campaignId)}/questions/recommendations?${query.toString()}`,
    undefined,
    'Failed to load question recommendations',
  );
}

export interface AiProposedQuestion {
  question_text: string;
  expected_answer: string;
  topic?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
}

export interface AiProposeQuestionsResponse {
  questions: AiProposedQuestion[];
  remaining_changes: number;
  max_changes: number;
}

export function getAiQuestionProposals(
  campaignId: string,
): Promise<AiProposeQuestionsResponse> {
  return apiJson<AiProposeQuestionsResponse>(
    `${campaignPath(campaignId)}/questions/ai-propose`,
    { method: 'POST' },
    'Failed to propose AI questions',
  );
}

export function getAiQuestionProposalsStatus(
  campaignId: string,
): Promise<{ remaining_changes: number; max_changes: number; used: number }> {
  return apiJson<{ remaining_changes: number; max_changes: number; used: number }>(
    `${campaignPath(campaignId)}/questions/ai-propose-status`,
    undefined,
    'Failed to get AI question proposals status',
  );
}

export function createCampaignImportBatch(
  campaignId: string,
): Promise<CampaignImportBatch> {
  return apiJson(
    `${campaignPath(campaignId)}/cv-import/batches`,
    { method: 'POST' },
    'Failed to create CV import batch',
  );
}

export function listCampaignImportItems(
  campaignId: string,
): Promise<CampaignImportItem[]> {
  return apiJson(
    `${campaignPath(campaignId)}/cv-import/items`,
    undefined,
    'Failed to load imported CVs',
  );
}

export function requestCampaignImportUpload(
  campaignId: string,
  batchId: string,
  file: File,
): Promise<CampaignImportUploadTarget> {
  return apiJson(
    `${campaignPath(campaignId)}/cv-import/batches/${encodeURIComponent(batchId)}/upload-url`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: file.name, file_size: file.size }),
    },
    'Failed to request CV upload',
  );
}

export async function uploadCampaignImportFile({
  campaignId,
  batchId,
  file,
}: {
  campaignId: string;
  batchId: string;
  file: File;
}): Promise<void> {
  const target = await requestCampaignImportUpload(campaignId, batchId, file);
  const upload = await fetch(target.upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/pdf' },
    body: file,
  });
  if (!upload.ok) {
    throw new Error(`MinIO upload failed (${upload.status})`);
  }

  await apiRequest(
    `${campaignPath(campaignId)}/cv-import/batches/${encodeURIComponent(batchId)}/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        import_item_id: target.import_item_id,
        file_id: target.file_id,
        file_size: file.size,
        original_filename: file.name,
      }),
    },
    'Failed to confirm CV upload',
  );
}

export function updateCampaignImportItem(
  campaignId: string,
  itemId: string,
  input: UpdateCampaignImportItemInput,
): Promise<unknown> {
  return apiJson(
    importItemPath(campaignId, itemId),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'Failed to save imported CV',
  );
}

export function confirmCampaignImportItem(
  campaignId: string,
  item: Pick<
    CampaignImportItem,
    'id' | 'extracted_email' | 'extracted_full_name' | 'extracted_phone'
  >,
): Promise<unknown> {
  return apiJson(
    `${importItemPath(campaignId, item.id)}/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: item.extracted_email,
        full_name: item.extracted_full_name,
        phone: item.extracted_phone || undefined,
      }),
    },
    'Failed to confirm imported CV',
  );
}

export function deleteCampaignImportItem(
  campaignId: string,
  itemId: string,
): Promise<Response> {
  return apiRequest(
    importItemPath(campaignId, itemId),
    { method: 'DELETE' },
    'Failed to delete imported CV',
  );
}
