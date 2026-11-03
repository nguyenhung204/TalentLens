/** Coverage matrix and CV-derived competency series. */

import type { CvAnalysisResult } from '@/types/cv-analysis';
import type {
  CoverageItem,
  CoverageStatus,
  ReportTone,
  SessionDetail,
} from '@/types/report';
import { toNumber } from './common';
import { scoreTone } from './fit';
import type { ScoreDatum } from './transcript';

function asCoverageStatus(value: unknown): CoverageStatus {
  const raw = String(value ?? '').toLowerCase().replace(/-/g, '_');
  if (raw === 'covered' || raw === 'mentioned' || raw === 'present') return 'covered';
  if (raw === 'vague' || raw === 'partial' || raw === 'weak') return 'vague';
  return 'missing';
}

function readCoverageItem(raw: unknown): CoverageItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const concept = String(obj.concept ?? '').trim();
  if (!concept) return null;
  const start = toNumber(obj.start_ms ?? obj.startMs);
  const end = toNumber(obj.end_ms ?? obj.endMs);
  return {
    concept,
    status: asCoverageStatus(obj.status),
    quote: obj.quote != null ? String(obj.quote) : '',
    source_question_index: toNumber(obj.source_question_index ?? obj.sourceQuestionIndex) ?? 0,
    assigned_question_index:
      toNumber(obj.assigned_question_index ?? obj.assignedQuestionIndex) ?? 0,
    start_ms: start,
    end_ms: end,
  };
}

/** Coverage matrix from coverage_json column or summary.coverage. */
export function readCoverageItems(
  session: Pick<SessionDetail, 'coverage_json' | 'summary'> | null | undefined,
): CoverageItem[] {
  const fromColumn = session?.coverage_json;
  const fromSummary = session?.summary?.coverage ?? session?.summary?.Coverage;
  const raw =
    fromColumn && typeof fromColumn === 'object' && !Array.isArray(fromColumn)
      ? (fromColumn as { items?: unknown }).items ?? fromColumn
      : fromColumn ?? fromSummary;
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? ((raw as { items: unknown[] }).items)
      : [];
  return list
    .map(readCoverageItem)
    .filter((item): item is CoverageItem => item != null);
}

export function coverageTone(status: string): ReportTone {
  const normalized = asCoverageStatus(status);
  if (normalized === 'covered') return 'good';
  if (normalized === 'vague') return 'fair';
  return 'poor';
}

export function coverageForQuestion(
  items: CoverageItem[],
  questionIndex: number,
): CoverageItem[] {
  return items.filter(
    (item) =>
      item.assigned_question_index === questionIndex ||
      item.source_question_index === questionIndex,
  );
}

/**
 * Competency bars from the CV analysis. Labelled as CV-derived at the call site
 * because it is evidence from the document, not from the interview answers.
 */
export function competencySeries(cv: CvAnalysisResult | null): ScoreDatum[] {
  const profile = cv?.competency_profile;
  if (!profile) return [];
  const domains = [profile.primary_domain, ...(profile.secondary_domains ?? [])];
  return domains.flatMap<ScoreDatum>((domain) => {
    if (!domain) return [];
    const confidence = toNumber(domain.confidence_score) ?? 0;
    const score = Math.max(0, Math.min(10, confidence * 10));
    return [
      {
        key: domain.domain,
        label: domain.domain,
        score,
        tone: scoreTone(score),
        needsReview: false,
      },
    ];
  });
}
