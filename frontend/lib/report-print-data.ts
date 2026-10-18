import { resolveHrBriefing } from '@/lib/hr-briefing';
import { readCoverageItems } from '@/lib/report-model';
import type { CvAnalysisResult } from '@/types/cv-analysis';
import type { JdMatchResult } from '@/types/jd-match';
import type { CoverageItem, SessionDetail } from '@/types/report';

export interface ReportPrintQaEntry {
  question_index: number;
  question_text: string;
  answer_text: string | null;
  score: number | null;
  answer_summary?: string | null;
  expected_answer_fit?: string | null;
  semantic_match?: Record<string, unknown> | null;
  feedback?: Record<string, unknown> | null;
}

export interface ReportPrintSessionDetail {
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
  questions: ReportPrintQaEntry[];
}

export interface ReportPrintChapter {
  question_index: number;
  sentence_index: number;
  start_ms: number;
  end_ms: number;
  sentence_text?: string;
  text?: string;
}

export interface ReportPrintBundle {
  session: ReportPrintSessionDetail | null;
  chapters: ReportPrintChapter[];
  cv: CvAnalysisResult | null;
  jdMatch: JdMatchResult | null;
  integrity: Record<string, unknown> | null;
  /** Raw media bundle (P4 proctoring events, interrupts); null if unavailable. */
  media?: Record<string, unknown> | null;
  /** P6 corrections; null when the endpoint is unavailable. */
  transcriptReview?: { corrections?: Array<{ question_index: number }> } | null;
  error: string | null;
}

export function reportPrintSummaryText(
  summary: Record<string, unknown> | null | undefined,
): string {
  if (!summary) return '';
  return (
    (summary.summaryText as string) ||
    (summary.summary_text as string) ||
    ''
  );
}

export function reportPrintBriefing(cv: CvAnalysisResult | null) {
  return cv ? resolveHrBriefing(cv) : null;
}

export function reportPrintCoverageItems(
  session: ReportPrintSessionDetail | null | undefined,
): CoverageItem[] {
  if (!session) return [];
  return readCoverageItems(session as Pick<SessionDetail, 'coverage_json' | 'summary'>);
}
