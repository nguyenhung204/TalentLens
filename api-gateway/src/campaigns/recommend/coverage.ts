import type {
  CoverageBucket,
  QuestionBankRow,
  RecommendCoverage,
} from './types';

function itemBlob(item: QuestionBankRow): string {
  const tags = Array.isArray(item.tags) ? item.tags.join(' ') : '';
  return [
    String(item.question_text_en ?? ''),
    String(item.question_text_vi ?? ''),
    String(item.category ?? ''),
    tags,
  ]
    .join(' ')
    .toLowerCase();
}

function covers(competency: string, items: QuestionBankRow[]): boolean {
  const needle = competency.toLowerCase().trim();
  if (needle.length < 2) return false;
  return items.some((item) => itemBlob(item).includes(needle));
}

export function buildCoverageBucket(
  competencies: string[],
  items: QuestionBankRow[],
): CoverageBucket {
  const matched: string[] = [];
  const missing: string[] = [];
  for (const c of competencies) {
    if (covers(c, items)) matched.push(c);
    else missing.push(c);
  }
  return { matched, missing };
}

export function buildDualCoverage(
  competencies: string[],
  candidatePool: QuestionBankRow[],
  recommended: QuestionBankRow[],
): RecommendCoverage {
  const enabled = competencies.length > 0;
  if (!enabled) {
    return {
      enabled: false,
      candidate: { matched: [], missing: [] },
      recommended: { matched: [], missing: [] },
    };
  }
  return {
    enabled: true,
    candidate: buildCoverageBucket(competencies, candidatePool),
    recommended: buildCoverageBucket(competencies, recommended),
  };
}

export function coveragePercent(
  coverage: RecommendCoverage,
  competencyCount: number,
): number | null {
  if (!coverage.enabled || competencyCount <= 0) return null;
  return Math.round(
    (100 * coverage.recommended.matched.length) / competencyCount,
  );
}
