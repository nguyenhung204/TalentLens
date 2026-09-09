import { apiJson } from '@/lib/api-client';
import { listCampaignCandidates } from '@/features/candidates/api';
import { getCampaign } from '@/features/campaigns/api';
import type { CampaignSummary } from '@/features/campaigns/types';
import type { CvAnalysisResult } from '@/types/cv-analysis';
import type { AuditEntry, SessionConsent, SessionDetail } from '@/types/report';
import type {
  CandidateReviewResources,
  OptionalReportResource,
  PdfExportResult,
  ReportMediaBundle,
} from './types';

function sessionPath(sessionId: string): string {
  return encodeURIComponent(sessionId);
}

async function optionalResource<T>(
  load: () => Promise<T>,
): Promise<OptionalReportResource<T>> {
  try {
    return { data: await load(), unavailable: false };
  } catch {
    return { data: null, unavailable: true };
  }
}

function getInterviewHistory(sessionId: string): Promise<SessionDetail> {
  return apiJson(
    `/history/${sessionPath(sessionId)}`,
    undefined,
    'Failed to load interview history',
  );
}

function getReportMedia(sessionId: string): Promise<ReportMediaBundle> {
  return apiJson(
    `/media/sessions/${sessionPath(sessionId)}`,
    undefined,
    'Failed to load interview media',
  );
}

function getSessionConsent(sessionId: string): Promise<SessionConsent> {
  return apiJson(
    `/consents/sessions/${sessionPath(sessionId)}`,
    undefined,
    'Failed to load interview consent',
  );
}

function getSessionAudit(
  sessionId: string,
): Promise<{ entries: AuditEntry[] }> {
  return apiJson(
    `/reports/${sessionPath(sessionId)}/audit`,
    undefined,
    'Failed to load report audit trail',
  );
}

function getCvAnalysis(fileId: string): Promise<CvAnalysisResult> {
  return apiJson(
    `/cv/${encodeURIComponent(fileId)}/analysis`,
    undefined,
    'Failed to load CV analysis',
  );
}

/** Loads the report's independent resources without making optional panels fatal. */
export async function loadCandidateReview(
  campaignId: string,
  candidateId: string,
): Promise<CandidateReviewResources> {
  const [campaign, candidates] = await Promise.all([
    optionalResource<CampaignSummary>(() => getCampaign(campaignId)),
    listCampaignCandidates(campaignId),
  ]);
  const candidate =
    candidates.find((row) => row.candidate_id === candidateId) ?? null;
  const cvDocumentId = candidate?.cv_document_id;

  if (!candidate?.session_id) {
    return {
      candidate,
      campaign: campaign.data,
      session: null,
      media: null,
      consent: { data: null, unavailable: false },
      audit: { data: null, unavailable: false },
      cvAnalysis: cvDocumentId
        ? (await optionalResource(() => getCvAnalysis(cvDocumentId))).data
        : null,
    };
  }

  const sessionId = candidate.session_id;
  const [session, media, consent, audit, cvAnalysis] = await Promise.all([
    optionalResource(() => getInterviewHistory(sessionId)),
    optionalResource(() => getReportMedia(sessionId)),
    optionalResource(() => getSessionConsent(sessionId)),
    optionalResource(() => getSessionAudit(sessionId)),
    cvDocumentId
      ? optionalResource(() => getCvAnalysis(cvDocumentId))
      : Promise.resolve({ data: null, unavailable: false }),
  ]);

  return {
    candidate,
    campaign: campaign.data,
    session: session.data,
    media: media.data,
    consent,
    audit,
    cvAnalysis: cvAnalysis.data,
  };
}

export function requestCandidateReportPdf(
  sessionId: string,
): Promise<PdfExportResult> {
  return apiJson(
    `/reports/export/${sessionPath(sessionId)}/pdf`,
    undefined,
    'Failed to export report',
  );
}
