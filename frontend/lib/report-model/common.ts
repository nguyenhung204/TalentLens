/**
 * Pure derivation layer for the HR candidate report: review flags, formatting.
 * No React, no fetching.
 */

import type { TFunction } from '@/lib/i18n';
import type { QAEntry } from '@/types/report';

/* ───────────────────────── review flags ───────────────────────── */

/**
 * The evaluator marks uncertain output two ways: a boolean field and a literal
 * marker appended to text. Both must be honoured or flagged answers slip past HR.
 */
export const REVIEW_FLAG = '[needs_human_review]';

export function hasReviewFlag(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'string') return value.includes(REVIEW_FLAG);
  return false;
}

export function stripReviewFlag(text: string): string {
  return text.replace(/\n?\[needs_human_review\]/gi, '').trim();
}

export function qaNeedsReview(qa: QAEntry): boolean {
  return (
    hasReviewFlag(qa.answer_summary) ||
    hasReviewFlag(qa.feedback?.needs_human_review) ||
    hasReviewFlag(qa.semantic_match?.needs_human_review)
  );
}

export function summaryNeedsReview(
  summary: Record<string, unknown> | null | undefined,
): boolean {
  if (!summary) return false;
  return (
    hasReviewFlag(summary.summaryText) ||
    hasReviewFlag(summary.summary_text) ||
    hasReviewFlag(summary.summary) ||
    hasReviewFlag(summary.needs_human_review)
  );
}

/* ───────────────────────── formatting ───────────────────────── */

export function formatMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '-';
  return formatMs(Number(seconds) * 1000);
}

export function formatDateTime(
  value: string | null | undefined,
  locale: string,
): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatPercent(
  value: number | string | null | undefined,
): string {
  const num = toNumber(value);
  if (num == null) return '-';
  // Ratios arrive as 0–1; percentages already as 0–100.
  const pct = num <= 1 ? num * 100 : num;
  return `${Math.round(pct)}%`;
}

export function toNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Workflow reserves index 0 for the greeting turn. Pass `t` for the localized
 * greeting label; the English fallback only serves non-UI callers.
 */
export function questionLabel(questionIndex: number, t?: TFunction): string {
  if (questionIndex > 0) return `Q${questionIndex}`;
  return t ? t('review.questionGreeting') : 'Greeting';
}

/**
 * Stable, human-quotable report reference. Derived rather than stored so it is
 * identical in the UI, the PDF and any support thread about the same session.
 */
export function reportReference(
  sessionId: string | null | undefined,
  timestamp: string | null | undefined,
): string {
  if (!sessionId) return 'RPT-PENDING';
  const year = timestamp ? new Date(timestamp).getFullYear() : null;
  const yearPart =
    year && Number.isFinite(year) ? year : new Date().getFullYear();
  const suffix = sessionId.replace(/-/g, '').slice(0, 6).toUpperCase();
  return `RPT-${yearPart}-${suffix}`;
}
