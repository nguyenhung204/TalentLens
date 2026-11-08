import { apiJson } from '@/lib/api-client';
import { listAllCampaignCandidates } from '@/features/candidates/api';
import { getCampaign } from '@/features/campaigns/api';
import type { CampaignSummary } from '@/features/campaigns/types';
import type {
  ReportPrintBundle,
  ReportPrintChapter,
  ReportPrintSessionDetail,
} from '@/lib/report-print-data';
import type { CvAnalysisResult } from '@/types/cv-analysis';
import type { JdMatchResult } from '@/types/jd-match';
import type { AuditEntry, SessionConsent, SessionDetail } from '@/types/report';
import type {
  ReEvaluationStarted,
  TranscriptCorrectionResult,
  TranscriptReview,
} from '@/types/report-proctoring';
import type {
  CandidateReviewResources,
  HrDecisionState,
  HrDecisionValue,
  HrDecisionView,
  OptionalReportResource,
  ReportListItem,
  ReportMediaBundle,
} from './types';

function sessionPath(sessionId: string): string {
  return encodeURIComponent(sessionId);
}

/** Independent HR report queue; candidates/jobs do not supply report state. */
export function listReports(): Promise<ReportListItem[]> {
  return apiJson('/reports', undefined, 'Failed to load reports');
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

/** Session status only, for the report page's "why is there no report yet" state. */
export async function getReportSessionStatus(
  sessionId: string,
): Promise<string | null> {
  try {
    const detail = await getInterviewHistory(sessionId);
    return detail.status ?? null;
  } catch {
    return null;
  }
}

function getInterviewHistory(sessionId: string): Promise<SessionDetail> {
  return apiJson(
    `/history/${sessionPath(sessionId)}`,
    undefined,
    'Failed to load interview history',
  );
}

/** HR media bundle only (PiP URL, chapters, proctoring) — cheap to poll. */
export function getReportMedia(sessionId: string): Promise<ReportMediaBundle> {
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

export function getJdMatch(fileId: string): Promise<JdMatchResult | null> {
  return apiJson<JdMatchResult | { message?: string }>(
    `/cv/${encodeURIComponent(fileId)}/match`,
    undefined,
    'Failed to load JD match',
  ).then((res) => {
    if (res && typeof res === 'object' && 'overall_score' in res && res.overall_score) {
      return res as JdMatchResult;
    }
    return null;
  });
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
    listAllCampaignCandidates(campaignId),
  ]);
  const candidate =
    candidates.find((row) => row.candidate_id === candidateId) ?? null;
  const cvDocumentId = candidate?.cv_document_id;

  if (!candidate?.session_id) {
    const [jdMatch, cvAnalysis] = cvDocumentId
      ? await Promise.all([
          optionalResource(() => getJdMatch(cvDocumentId)),
          optionalResource(() => getCvAnalysis(cvDocumentId)),
        ])
      : [{ data: null, unavailable: false }, { data: null, unavailable: false }];

    return {
      candidate,
      campaign: campaign.data,
      session: null,
      media: null,
      consent: { data: null, unavailable: false },
      audit: { data: null, unavailable: false },
      jdMatch: jdMatch.data,
      cvAnalysis: cvAnalysis.data,
    };
  }

  const sessionId = candidate.session_id;
  const [session, media, consent, audit, jdMatch, cvAnalysis] = await Promise.all([
    optionalResource(() => getInterviewHistory(sessionId)),
    optionalResource(() => getReportMedia(sessionId)),
    optionalResource(() => getSessionConsent(sessionId)),
    optionalResource(() => getSessionAudit(sessionId)),
    cvDocumentId
      ? optionalResource(() => getJdMatch(cvDocumentId))
      : Promise.resolve({ data: null, unavailable: false }),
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
    jdMatch: jdMatch.data,
  };
}

/**
 * Everything the print view needs, loaded with the viewer's own session.
 * Only the interview history is required; the other panels degrade to empty.
 */
export async function loadReportPrintBundle(
  sessionId: string,
): Promise<ReportPrintBundle> {
  let session: ReportPrintSessionDetail;
  try {
    session = await apiJson<ReportPrintSessionDetail>(
      `/history/${sessionPath(sessionId)}`,
      undefined,
      'Failed to load interview history',
    );
  } catch (e) {
    return {
      session: null,
      chapters: [],
      cv: null,
      jdMatch: null,
      integrity: null,
      error: e instanceof Error ? e.message : 'Load failed',
    };
  }

  const cvId = session.cv_document_id;
  const [media, transcriptReview, cv, jdMatch] = await Promise.all([
    optionalResource(() => getReportMedia(sessionId)),
    optionalResource(() => getTranscriptReview(sessionId)),
    cvId
      ? optionalResource(() => getCvAnalysis(cvId))
      : Promise.resolve({ data: null, unavailable: false }),
    cvId
      ? optionalResource(() => getJdMatch(cvId))
      : Promise.resolve({ data: null, unavailable: false }),
  ]);
  const mediaRecord = media.data as unknown as Record<string, unknown> | null;

  return {
    session,
    chapters: (mediaRecord?.chapters ??
      mediaRecord?.sentence_transcript ??
      []) as ReportPrintChapter[],
    cv: cv.data,
    jdMatch: jdMatch.data,
    integrity:
      (mediaRecord?.integrity_report as Record<string, unknown> | null) ?? null,
    media: mediaRecord,
    transcriptReview: transcriptReview.data,
    error: null,
  };
}

/** P6: corrections, "needs re-evaluation" flag and the latest re-evaluation run. */
export function getTranscriptReview(sessionId: string): Promise<TranscriptReview> {
  return apiJson(
    `/reports/${sessionPath(sessionId)}/transcript-review`,
    undefined,
    'Failed to load transcript corrections',
  );
}

export function correctTranscript(
  sessionId: string,
  questionIndex: number,
  body: { text: string; reason: string },
): Promise<TranscriptCorrectionResult> {
  return apiJson(
    `/reports/${sessionPath(sessionId)}/transcript/${questionIndex}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Failed to save transcript correction',
  );
}

export function getReportDecision(sessionId: string): Promise<HrDecisionState> {
  return apiJson(
    `/reports/${sessionPath(sessionId)}/decision`,
    undefined,
    'Failed to load the decision',
  );
}

export function setReportDecision(
  sessionId: string,
  body: { decision: HrDecisionValue; note?: string },
): Promise<HrDecisionView> {
  return apiJson(
    `/reports/${sessionPath(sessionId)}/decision`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Failed to save the decision',
  );
}

/** 202 while the run starts; 409 when one is already running. */
export function requestReEvaluation(sessionId: string): Promise<ReEvaluationStarted> {
  return apiJson(
    `/reports/${sessionPath(sessionId)}/re-evaluate`,
    { method: 'POST' },
    'Failed to start re-evaluation',
  );
}

/** Translates AI-written report text into `target` (cached server-side). */
export async function translateReportTexts(
  texts: string[],
  target: 'en' | 'vi',
): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < texts.length; i += 150) {
    const res = await apiJson<{ texts: string[] }>(
      '/reports/translate',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_language: target, texts: texts.slice(i, i + 150) }),
      },
      'Failed to translate report',
    );
    out.push(...res.texts);
  }
  return out;
}
