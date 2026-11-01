/**
 * Pure derivation layer for the HR candidate report.
 *
 * Everything here maps stored evaluation/proctoring data onto the shapes the
 * report renders. No React, no fetching — so the numbers on screen, in the PDF
 * and in tests all come from one place.
 */

import type { TFunction } from '@/lib/i18n';
import type { CvAnalysisResult } from '@/types/cv-analysis';
import type {
  AuditEntry,
  Chapter,
  CoverageItem,
  CoverageStatus,
  IntegrityReport,
  InterruptEvent,
  QAEntry,
  ReportTone,
  SessionDetail,
  SystemStatusKind,
  TechnicalReport,
} from '@/types/report';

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

function readList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => stripReviewFlag(String(item ?? '')))
    .filter((item) => item.length > 0);
}

/* ───────────────────────── per-answer detail ───────────────────────── */

export interface AnswerCriterion {
  label: string;
  tone: ReportTone;
}

export interface AnswerDetail {
  matched: string[];
  missing: string[];
  hrNotes: string;
  /**
   * The stored evaluation has no weighted rubric dimensions, so the criterion
   * list is the evaluator's own strengths / weaknesses / suggestions rather
   * than invented weights.
   */
  criteria: AnswerCriterion[];
  reviewReason: string;
}

export function readAnswerDetail(qa: QAEntry): AnswerDetail {
  const semantic = qa.semantic_match ?? {};
  const feedback = qa.feedback ?? {};

  const criteria: AnswerCriterion[] = [
    ...readList(feedback.strengths).map<AnswerCriterion>((label) => ({
      label,
      tone: 'good',
    })),
    ...readList(feedback.weaknesses).map<AnswerCriterion>((label) => ({
      label,
      tone: 'poor',
    })),
    ...readList(feedback.improvement_suggestions).map<AnswerCriterion>(
      (label) => ({ label, tone: 'fair' }),
    ),
  ];

  const reviewReason = stripReviewFlag(
    String(
      feedback.critic_notes ??
        semantic.hr_notes ??
        feedback.follow_up_suggestion ??
        '',
    ),
  );

  return {
    matched: readList(semantic.matched_concepts),
    missing: readList(semantic.missing_concepts),
    hrNotes: stripReviewFlag(String(semantic.hr_notes ?? '')),
    criteria,
    reviewReason,
  };
}

/* ───────────────────────── charts ───────────────────────── */

export interface ScoreDatum {
  key: string;
  label: string;
  score: number;
  tone: ReportTone;
  needsReview: boolean;
}

/**
 * Score per answered question. This is the only score breakdown the interview
 * actually produces — there is no stored competency rubric per session.
 */
export function questionScoreSeries(session: SessionDetail | null): ScoreDatum[] {
  return (session?.questions ?? [])
    .filter((qa) => qa.question_index > 0 && toNumber(qa.score) != null)
    .map((qa) => {
      const score = toNumber(qa.score) as number;
      return {
        key: qa.id,
        label: questionLabel(qa.question_index),
        score,
        tone: scoreTone(score),
        needsReview: qaNeedsReview(qa),
      };
    });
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

/* ───────────────────────── clips ───────────────────────── */

export function chaptersByQuestion(
  chapters: Chapter[],
): Map<number, { chapter: Chapter; globalIdx: number }[]> {
  const map = new Map<number, { chapter: Chapter; globalIdx: number }[]>();
  chapters.forEach((chapter, globalIdx) => {
    const list = map.get(chapter.question_index) ?? [];
    list.push({ chapter, globalIdx });
    map.set(chapter.question_index, list);
  });
  return map;
}

/** Playback range covered by an answer, e.g. `0:42 – 1:38`. */
export function clipRange(chapters: Chapter[]): string | null {
  if (chapters.length === 0) return null;
  const start = Math.min(...chapters.map((c) => c.start_ms));
  const end = Math.max(...chapters.map((c) => c.end_ms));
  return `${formatMs(start)} – ${formatMs(end)}`;
}

/* ───────────────────────── session log ───────────────────────── */

export interface TimelineEntry {
  /** i18n key for the milestone label. */
  labelKey: string;
  timestamp: string;
  detail?: string;
}

/** Session milestones, ordered oldest first, skipping timestamps we never got. */
export function buildTimeline(
  session: SessionDetail | null,
  interrupts: InterruptEvent[],
): TimelineEntry[] {
  if (!session) return [];
  const entries: TimelineEntry[] = [];
  const push = (labelKey: string, ts: string | null | undefined, detail?: string) => {
    if (ts) entries.push({ labelKey, timestamp: ts, detail });
  };

  push('review.timelineCreated', session.created_at);
  push('review.timelineStarted', session.started_at);
  interrupts.forEach((event) => {
    push('review.timelinePaused', event.created_at, event.reasons.join(', '));
  });
  // `paused_at` only means something while the session is still paused; once it
  // resumes the interrupt events above are the record, so skip it to avoid
  // logging the same pause twice.
  if (session.status === 'paused') {
    push(
      'review.timelinePausedAt',
      session.paused_at,
      session.last_interrupt_reason ?? undefined,
    );
  }
  push('review.timelineCompleted', session.completed_at);

  return entries.sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  );
}

export function sortAuditEntries(entries: AuditEntry[]): AuditEntry[] {
  return [...entries].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

/* ───────────────────────── telemetry panels ───────────────────────── */

export interface TelemetryRow {
  key: string;
  label: string;
  value: string;
}

/** Keys the integrity worker writes today; anything new falls back to humanising. */
const TELEMETRY_LABELS: Record<string, string> = {
  face_present_ratio: 'Face present ratio',
  face_in_frame_ratio: 'Face in frame ratio',
  looking_away_ms: 'Looking away',
  multiple_faces_events: 'Multiple faces detected',
  face_missing_events: 'Face missing events',
  status: 'Status',
  overall_consistency_score: 'Speaker consistency',
  mismatched_turns_count: 'Mismatched turns',
  total_turns: 'Total turns',
  scripted_turns_count: 'Scripted-looking turns',
  voice_score: 'Voice sub-score',
  cadence_score: 'Cadence sub-score',
  vision_score: 'Vision sub-score',
};

const RATIO_KEYS = /(ratio|score|confidence)$/;
const DURATION_KEYS = /_ms$/;

/**
 * Telemetry columns are JSONB with a worker-owned shape, so the panels render
 * whatever keys are present instead of hard-coding a schema that can drift.
 */
export function telemetryRows(
  source: Record<string, unknown> | null | undefined,
): TelemetryRow[] {
  if (!source) return [];
  return Object.entries(source)
    .filter(([, value]) => value != null && typeof value !== 'object')
    .map(([key, value]) => ({
      key,
      label: TELEMETRY_LABELS[key] ?? humanizeKey(key),
      value: formatTelemetryValue(key, value),
    }));
}

function humanizeKey(key: string): string {
  const words = key.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function formatTelemetryValue(key: string, value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  const num = toNumber(value);
  if (num == null) return String(value);
  if (DURATION_KEYS.test(key)) return formatMs(num);
  if (RATIO_KEYS.test(key)) {
    return num <= 1 ? num.toFixed(2) : String(num);
  }
  return String(num);
}

/** Cross-layer anti-cheat alerts live either at the top level or in the scorecard. */
export function securityAlerts(
  integrity: IntegrityReport | null,
): string[] {
  if (!integrity) return [];
  if (Array.isArray(integrity.security_alerts)) return integrity.security_alerts;
  const fromScorecard = (
    integrity.scorecard as { security_alerts?: unknown } | null
  )?.security_alerts;
  return Array.isArray(fromScorecard) ? (fromScorecard as string[]) : [];
}

export function trustWeights(
  integrity: IntegrityReport | null,
): Record<string, unknown> | null {
  const applied = (
    integrity?.scorecard as { weights_applied?: Record<string, unknown> } | null
  )?.weights_applied;
  return applied ?? null;
}

/* ───────────────────────── system status ───────────────────────── */

export interface SystemStatus {
  kind: SystemStatusKind;
  /** i18n keys plus already-localised counts, joined by the caller. */
  reasons: string[];
}

export function deriveSystemStatus(
  integrity: IntegrityReport | null,
  technical: TechnicalReport | null,
  interrupts: InterruptEvent[],
  sessionStatus: string | undefined,
): SystemStatus {
  const tag = integrity?.integrity_tag?.toUpperCase();
  const alerts = securityAlerts(integrity);

  const reasons: string[] = [];
  if (interrupts.length > 0) reasons.push(`interrupts:${interrupts.length}`);
  if (tag && tag !== 'GREEN') reasons.push(`integrity:${tag}`);
  if (alerts.length > 0) reasons.push(`alerts:${alerts.length}`);
  if (technical) {
    const technicalHits =
      technical.tab_switch_count +
      technical.fullscreen_exit_count +
      technical.screen_share_stop_count;
    if (technicalHits > 0) reasons.push(`technical:${technicalHits}`);
  }

  if (sessionStatus === 'system_failed') {
    reasons.push('system:failed');
  }

  if (reasons.length > 0) return { kind: 'attention', reasons };

  const settled =
    sessionStatus === 'completed' ||
    sessionStatus === 'forfeited' ||
    sessionStatus === 'system_failed' ||
    integrity != null ||
    technical != null;

  return settled ? { kind: 'clear', reasons: [] } : { kind: 'processing', reasons: [] };
}
