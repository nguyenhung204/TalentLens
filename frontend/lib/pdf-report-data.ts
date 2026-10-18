import { resolveHrBriefing } from '@/lib/hr-briefing';
import { readCoverageItems } from '@/lib/report-model';
import type { CvAnalysisResult } from '@/types/cv-analysis';
import type { JdMatchResult } from '@/types/jd-match';
import type { CoverageItem, SessionDetail } from '@/types/report';

export interface PdfQaEntry {
  question_index: number;
  question_text: string;
  answer_text: string | null;
  score: number | null;
  answer_summary?: string | null;
  expected_answer_fit?: string | null;
  semantic_match?: Record<string, unknown> | null;
  feedback?: Record<string, unknown> | null;
}

export interface PdfSessionDetail {
  id: string;
  overall_score: number | null;
  summary: Record<string, unknown> | null;
  coverage_json?: unknown;
  cv_document_id?: string | null;
  started_at?: string | null;
  created_at?: string | null;
  completed_at?: string | null;
  duration_seconds?: number | null;
  attempt_count?: number | null;
  max_attempts?: number | null;
  questions: PdfQaEntry[];
}

export interface PdfChapter {
  question_index: number;
  sentence_index: number;
  start_ms: number;
  end_ms: number;
  sentence_text?: string;
  text?: string;
}

export interface PdfReportBundle {
  session: PdfSessionDetail | null;
  chapters: PdfChapter[];
  cv: CvAnalysisResult | null;
  jdMatch: JdMatchResult | null;
  integrity: Record<string, unknown> | null;
  /** Raw media bundle (P4 proctoring events, interrupts); null if unavailable. */
  media?: Record<string, unknown> | null;
  /** P6 corrections; null when the endpoint is unavailable. */
  transcriptReview?: { corrections?: Array<{ question_index: number }> } | null;
  error: string | null;
}

/**
 * Server-side fetch for Puppeteer PDF template.
 * Uses Docker-internal API URL — never browser CORS / localhost.
 */
export function pdfApiBaseUrl(): string {
  return (
    process.env.API_INTERNAL_URL ||
    process.env.PDF_API_INTERNAL_URL ||
    'http://api-gateway:3001'
  ).replace(/\/$/, '');
}

async function serverGet(
  path: string,
  authToken: string | null | undefined,
): Promise<Response> {
  const headers: HeadersInit = { Accept: 'application/json' };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  return fetch(`${pdfApiBaseUrl()}${path}`, {
    headers,
    cache: 'no-store',
  });
}

export async function loadPdfReportBundle(
  sessionId: string,
  authToken: string | null | undefined,
): Promise<PdfReportBundle> {
  try {
    const historyRes = await serverGet(`/history/${sessionId}`, authToken);
    if (!historyRes.ok) {
      return {
        session: null,
        chapters: [],
        cv: null,
        jdMatch: null,
        integrity: null,
        error: `Failed to load session (${historyRes.status})`,
      };
    }
    const session = (await historyRes.json()) as PdfSessionDetail;

    let chapters: PdfChapter[] = [];
    let integrity: Record<string, unknown> | null = null;
    let media: Record<string, unknown> | null = null;
    const [mediaRes, reviewRes] = await Promise.all([
      serverGet(`/media/sessions/${sessionId}`, authToken),
      serverGet(`/reports/${sessionId}/transcript-review`, authToken).catch(() => null),
    ]);
    if (mediaRes.ok) {
      media = (await mediaRes.json()) as Record<string, unknown>;
      chapters = (media.chapters ?? media.sentence_transcript ?? []) as PdfChapter[];
      integrity = (media.integrity_report as Record<string, unknown> | null) ?? null;
    }
    const transcriptReview = reviewRes?.ok
      ? ((await reviewRes.json()) as PdfReportBundle['transcriptReview'])
      : null;

    let cv: CvAnalysisResult | null = null;
    let jdMatch: JdMatchResult | null = null;
    const cvId = session.cv_document_id;
    if (cvId) {
      const [cvRes, matchRes] = await Promise.all([
        serverGet(`/cv/${cvId}/analysis`, authToken),
        serverGet(`/cv/${cvId}/match`, authToken),
      ]);
      if (cvRes.ok) {
        cv = (await cvRes.json()) as CvAnalysisResult;
      }
      if (matchRes.ok) {
        const matchData = (await matchRes.json()) as JdMatchResult;
        if (matchData && typeof matchData === 'object' && 'overall_score' in matchData && matchData.overall_score) {
          jdMatch = matchData;
        }
      }
    }

    return { session, chapters, cv, jdMatch, integrity, media, transcriptReview, error: null };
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
}

export function pdfSummaryText(
  summary: Record<string, unknown> | null | undefined,
): string {
  if (!summary) return '';
  return (
    (summary.summaryText as string) ||
    (summary.summary_text as string) ||
    ''
  );
}

export function pdfBriefing(cv: CvAnalysisResult | null) {
  return cv ? resolveHrBriefing(cv) : null;
}

export function pdfCoverageItems(
  session: PdfSessionDetail | null | undefined,
): CoverageItem[] {
  if (!session) return [];
  return readCoverageItems(session as Pick<SessionDetail, 'coverage_json' | 'summary'>);
}
