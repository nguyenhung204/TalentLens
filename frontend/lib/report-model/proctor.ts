/** Session timeline, telemetry panels, anti-cheat alerts and system status. */

import type {
  AuditEntry,
  IntegrityReport,
  InterruptEvent,
  SessionDetail,
  SystemStatusKind,
  TechnicalReport,
} from '@/types/report';
import { formatMs, toNumber } from './common';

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
  face_missing_events: 'Times not in the camera frame',
  face_missing_ms: 'Time not in the camera frame',
  multiple_faces_ms: 'Time with more than one face',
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
