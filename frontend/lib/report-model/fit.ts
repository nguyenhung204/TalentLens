/** Tones, role-fit band and executive summary. */

import type { ReportTone, SessionDetail } from '@/types/report';
import { summaryNeedsReview, stripReviewFlag, toNumber } from './common';
import { readList } from './lists';

/* ───────────────────────── tones ───────────────────────── */

/**
 * Scores are stored on a 0–10 scale. Bands follow the evaluator's rating bands
 * (ai-service RATING_BANDS: below 5 is weak, 7 and above is good or better) so
 * a "Good" rating never renders with a "fair" colour.
 */
export function scoreTone(score: number | null | undefined): ReportTone {
  const num = toNumber(score);
  if (num == null) return 'neutral';
  if (num >= 7) return 'good';
  if (num >= 5) return 'fair';
  return 'poor';
}

/**
 * How well an interview fits the campaign's role, as a band instead of a
 * number. The stored 0-10 value measures fit to the JD, not the candidate's
 * ability, so HR is shown a level. Cut-offs reuse scoreTone's bands (below 5
 * weak, 7 and above good) with a top band from 8.
 */
export type FitLevel = 'low' | 'partial' | 'good' | 'strong';

export const FIT_LEVELS: readonly FitLevel[] = ['low', 'partial', 'good', 'strong'];

export function fitLevel(score: unknown): FitLevel | null {
  const num = toNumber(score);
  if (num == null) return null;
  if (num >= 8) return 'strong';
  if (num >= 7) return 'good';
  if (num >= 5) return 'partial';
  return 'low';
}

export function fitBandTone(level: FitLevel | null): ReportTone {
  if (level === 'strong' || level === 'good') return 'good';
  if (level === 'partial') return 'fair';
  if (level === 'low') return 'poor';
  return 'neutral';
}

export function ratingTone(rating: string): ReportTone {
  const value = rating.toLowerCase();
  if (/(poor|weak|fail|low)/.test(value)) return 'poor';
  if (/(needs improvement|fair|average|mixed|partial)/.test(value)) return 'fair';
  if (/(good|strong|excellent|great|pass)/.test(value)) return 'good';
  return 'neutral';
}

/** Trust score is stored 0–1. */
export function trustTone(tag: string | null | undefined): ReportTone {
  switch ((tag ?? '').toUpperCase()) {
    case 'GREEN':
      return 'good';
    case 'YELLOW':
      return 'fair';
    case 'RED':
      return 'poor';
    default:
      return 'neutral';
  }
}

export const FIT_TONE: Record<string, ReportTone> = {
  strong_match: 'good',
  partial_match: 'fair',
  weak_match: 'fair',
  no_match: 'poor',
};

export function fitTone(fit: string | null | undefined): ReportTone {
  return FIT_TONE[(fit ?? '').toLowerCase()] ?? 'neutral';
}

/* ───────────────────────── executive summary ───────────────────────── */

export interface ExecutiveSummary {
  text: string;
  rating: string;
  tone: ReportTone;
  strengths: string[];
  improvements: string[];
  recommendations: string[];
  needsReview: boolean;
}

/**
 * The evaluator has written this JSONB in camelCase and snake_case across
 * versions, so every field is read through both spellings.
 */
export function readExecutiveSummary(
  session: SessionDetail | null,
): ExecutiveSummary {
  const summary = session?.summary ?? null;
  const text = stripReviewFlag(
    String(
      summary?.summaryText ?? summary?.summary_text ?? summary?.summary ?? '',
    ),
  );
  const rating = String(
    summary?.performanceRating ?? summary?.performance_rating ?? '',
  );
  const tone =
    ratingTone(rating) !== 'neutral'
      ? ratingTone(rating)
      : scoreTone(session?.overall_score);

  return {
    text,
    rating,
    tone,
    strengths: readList(summary?.strengths),
    improvements: readList(
      summary?.areasForImprovement ?? summary?.areas_for_improvement,
    ),
    recommendations: readList(summary?.recommendations),
    needsReview: summaryNeedsReview(summary),
  };
}
