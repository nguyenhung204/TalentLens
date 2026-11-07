'use client';

import type { RefObject } from 'react';
import { Warning } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { localizeIntegrityNotice } from '@/lib/integrity-notices';
import {
  formatDateTime,
  formatMs,
  formatPercent,
  questionLabel,
  securityAlerts,
  toNumber,
  trustTone,
} from '@/lib/report-model';
import type { IntegrityReport, InterruptEvent, TechnicalEvent, TechnicalReport } from '@/types/report';
import type { ProctoringEvent } from '@/types/report-proctoring';
import { EmptyNote, Eyebrow, LogRow, MetricRow, Notice, Pill, ReportCard, SectionTitle, StatCell } from './primitives';
import { ProctoringTimeline } from './proctoring-timeline';
import type { PlaybackMemory } from './report-pip-player';
import { countEventsByType, signalSubScores, voiceStatusKey } from './report-insights';

interface Props {
  t: TFunction;
  locale: string;
  technicalReport: TechnicalReport | null;
  integrityReport: IntegrityReport | null;
  interruptEvents: InterruptEvent[];
  technicalEvents: TechnicalEvent[];
  /** P4; empty for sessions recorded before round 4. */
  proctoringEvents?: ProctoringEvent[];
  captureFlags?: string[];
  pipPlaybackUrl?: string | null;
  pipStatus?: string | null;
  pipError?: string | null;
  onRefreshPip?: () => Promise<string | null>;
  playback?: RefObject<PlaybackMemory>;
}

type SignalKind = 'count' | 'duration' | 'percent' | 'voiceStatus';
type SignalField = { key: string; labelKey: string; kind: SignalKind };

const VISION_FIELDS: SignalField[] = [
  { key: 'looking_away_ms', labelKey: 'review.signalLookingAway', kind: 'duration' },
  { key: 'face_present_ratio', labelKey: 'review.signalFacePresent', kind: 'percent' },
  { key: 'face_in_frame_ratio', labelKey: 'review.signalFaceInFrame', kind: 'percent' },
  { key: 'face_missing_events', labelKey: 'review.signalFaceMissing', kind: 'count' },
  { key: 'multiple_faces_events', labelKey: 'review.signalMultipleFaces', kind: 'count' },
  { key: 'face_missing_ms', labelKey: 'review.signalFaceMissingTime', kind: 'duration' },
  { key: 'multiple_faces_ms', labelKey: 'review.signalMultipleFacesTime', kind: 'duration' },
];
const VOICE_FIELDS: SignalField[] = [
  { key: 'status', labelKey: 'review.signalVoiceCheck', kind: 'voiceStatus' },
  { key: 'overall_consistency_score', labelKey: 'review.signalVoiceConsistency', kind: 'percent' },
  { key: 'mismatched_turns_count', labelKey: 'review.signalVoiceMismatch', kind: 'count' },
];
const CADENCE_FIELDS: SignalField[] = [
  { key: 'total_turns', labelKey: 'review.signalAnswerCount', kind: 'count' },
  { key: 'scripted_turns_count', labelKey: 'review.signalScriptedAnswers', kind: 'count' },
];

export function TabProctor({
  t,
  locale,
  technicalReport,
  integrityReport,
  interruptEvents,
  technicalEvents,
  proctoringEvents = [],
  captureFlags = [],
  pipPlaybackUrl = null,
  pipStatus = null,
  pipError = null,
  onRefreshPip,
  playback,
}: Props) {
  const alerts = securityAlerts(integrityReport);
  const reviewNotice = localizeIntegrityNotice(
    t,
    (integrityReport?.scorecard as { review_notice?: unknown } | null)?.review_notice,
  );
  const needsReview = alerts.length > 0 || interruptEvents.length > 0 ||
    (integrityReport?.integrity_tag != null && integrityReport.integrity_tag.toUpperCase() !== 'GREEN');
  // Sub-scores live in scorecard.weights_applied (the scorecard is the full
  // worker report); reading scorecard.voice_score never matched anything.
  const subScores = signalSubScores(integrityReport);
  const signalScores = [
    { label: t('review.signalVoiceConsistency'), value: subScores.voice },
    { label: t('review.signalAnswerRhythm'), value: subScores.cadence },
    { label: t('review.signalCameraObservation'), value: subScores.vision },
  ].filter((signal): signal is { label: string; value: number } => signal.value != null);
  const trust = toNumber(integrityReport?.final_trust_score);
  const stats = proctorStats(technicalReport, integrityReport, interruptEvents, technicalEvents, proctoringEvents);
  const visionUnavailable = captureFlags.includes('vision_unavailable');

  return (
    <div className="space-y-6">
      <SectionTitle>{t('review.proctorTitle')}</SectionTitle>

      <Notice tone={needsReview ? 'fair' : 'good'}>
        <span className="font-medium">
          {needsReview ? t('review.conditionsReview') : t('review.conditionsClear')}
        </span>
        <p className="mt-1">{t('review.conditionsHint')}</p>
      </Notice>

      <ProctoringTimeline
        t={t}
        events={proctoringEvents}
        captureFlags={captureFlags}
        pipPlaybackUrl={pipPlaybackUrl}
        pipStatus={pipStatus}
        pipError={pipError}
        onRefreshPip={onRefreshPip}
        playback={playback}
      />

      {integrityReport ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <SignalPanel
            title={t('review.cameraObservations')}
            rows={
              visionUnavailable
                ? [{ label: t('review.signalCameraObservation'), value: t('report.vision.unavailable') }]
                : signalRows(integrityReport.vision_telemetry, VISION_FIELDS, t)
            }
            t={t}
          />
          <SignalPanel title={t('review.voiceObservations')} rows={voiceRows(integrityReport.voice_biometrics, proctoringEvents, t)} t={t} />
          <SignalPanel title={t('review.answerObservations')} rows={signalRows(integrityReport.behavioral_cadence, CADENCE_FIELDS, t)} t={t} />
        </div>
      ) : (
        <EmptyNote>{t('review.noIntegrityReport')}</EmptyNote>
      )}

      {stats ? (
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3" data-testid="proctor-stats">
          <StatCell label={t('review.facePresent')} value={stats.facePresent ?? t('report.stats.noData')} />
          <StatCell label={t('review.cameraCoverage')} value={stats.cameraCoverage ?? t('report.stats.noData')} />
          <StatCell label={t('review.tabSwitches')} value={stats.tabSwitches} />
          <StatCell label={t('report.stats.fullscreenExits')} value={stats.fullscreenExits} />
          <StatCell label={t('review.screenShareStops')} value={stats.screenShareStops} />
          <StatCell label={t('report.stats.cameraStops')} value={stats.cameraStops} />
        </div>
      ) : (
        <EmptyNote>{t('review.noTechnicalReport')}</EmptyNote>
      )}

      {trust != null && (
        <ReportCard>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <Eyebrow>{t('review.sessionStability')}</Eyebrow>
            <div className="flex items-center gap-2">
              <span className="font-report-mono text-[18px] font-medium tabular-nums text-foreground">
                {formatPercent(trust)}
              </span>
              <Pill tone={trustTone(integrityReport?.integrity_tag)}>
                {stabilityLabel(integrityReport?.integrity_tag, t)}
              </Pill>
            </div>
          </div>
          {signalScores.length > 0 && (
            <div className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 border-t border-border pt-3 sm:grid-cols-3">
              {signalScores.map((signal) => <MetricRow key={signal.label} label={signal.label} value={formatPercent(signal.value)} />)}
            </div>
          )}
          <p className="mt-3 text-[11px] italic text-muted">{t('review.sessionStabilityHint')}</p>
        </ReportCard>
      )}

      <ReportCard>
        <div className="flex items-baseline justify-between gap-3">
          <Eyebrow>{t('review.interruptEvents')}</Eyebrow>
          <span className="text-[11px] text-muted">{t('review.eventCount', { count: interruptEvents.length })}</span>
        </div>
        {interruptEvents.length === 0 ? (
          <p className="mt-2 text-[12.5px] italic text-muted">{t('review.noInterrupts')}</p>
        ) : (
          <ul className="mt-2.5 space-y-2">
            {interruptEvents.map((event) => (
              <li key={event.id} className="flex items-start gap-2 text-[12.5px] text-foreground">
                <Warning className="mt-0.5 shrink-0 text-warning" size={13} aria-hidden />
                <span>{t('review.interruptRecorded', {
                  question: questionLabel(event.question_index, t),
                  timestamp: formatDateTime(event.created_at, locale),
                  reason: event.reasons.map((reason) => eventLabel(reason, t)).join(', '),
                })}</span>
              </li>
            ))}
          </ul>
        )}
      </ReportCard>

      {technicalEvents.length > 0 && (
        <ReportCard>
          <Eyebrow>{t('review.sessionEvents')}</Eyebrow>
          <ul className="mt-3 space-y-2.5">
            {technicalEvents.map((event) => (
              <LogRow key={event.id} timestamp={formatDateTime(event.created_at, locale)} tag={questionLabel(event.question_index, t)} tone="fair">
                {eventLabel(event.event_type, t)}
              </LogRow>
            ))}
          </ul>
        </ReportCard>
      )}

      <p className="text-[12px] italic leading-relaxed text-muted">{t('review.conditionsDisclaimer')}</p>
      {reviewNotice && (
        <p className="text-[12px] italic leading-relaxed text-muted">{reviewNotice}</p>
      )}
    </div>
  );
}

function SignalPanel({ title, rows, t }: { title: string; rows: { label: string; value: string }[]; t: TFunction }) {
  return (
    <ReportCard>
      <Eyebrow>{title}</Eyebrow>
      <div className="mt-2.5 space-y-2">
        {rows.length > 0 ? rows.map((row) => <MetricRow key={row.label} label={row.label} value={row.value} />) : (
          <p className="text-[12.5px] italic text-muted">{t('review.telemetryPending')}</p>
        )}
      </div>
    </ReportCard>
  );
}

function signalRows(source: Record<string, unknown> | null, fields: SignalField[], t: TFunction) {
  return fields.flatMap((field) => {
    const value = source?.[field.key];
    if (value == null) return [];
    return [{ label: t(field.labelKey), value: signalValue(value, field.kind, t) }];
  });
}

/**
 * The consistency score compares whole answers, so another voice inside an
 * otherwise matching answer leaves it at 100%. The server's sliding
 * second-voice scan is a separate signal: show it here and count its answers
 * as needing review, or the panel contradicts the timeline above it.
 */
function voiceRows(source: Record<string, unknown> | null, events: ProctoringEvent[], t: TFunction) {
  const rows = signalRows(source, VOICE_FIELDS, t);
  const second = events.filter((e) => e.type === 'second_voice');
  if (second.length === 0) return rows;
  const answers = new Set(second.map((e) => e.questionIndex ?? `e:${e.id}`)).size;
  const mismatchLabel = t('review.signalVoiceMismatch');
  const merged = Math.max(answers, toNumber(source?.mismatched_turns_count) ?? 0);
  const withoutMismatch = rows.filter((r) => r.label !== mismatchLabel);
  return [
    ...withoutMismatch,
    { label: mismatchLabel, value: String(merged) },
    { label: t('review.signalSecondVoice'), value: String(second.length) },
  ];
}

function signalValue(value: unknown, kind: SignalKind, t: TFunction): string {
  if (kind === 'duration') return formatMs(toNumber(value) ?? 0);
  if (kind === 'percent') return formatPercent(toNumber(value));
  // The worker writes COMPLETED (voice.py); READY/OK are kept for old rows.
  if (kind === 'voiceStatus') return t(voiceStatusKey(value));
  return String(toNumber(value) ?? 0);
}

function eventLabel(eventType: string, t: TFunction): string {
  const label = t(`interview.reason.${eventType}`);
  return label === `interview.reason.${eventType}` ? t('review.interruptEvent') : label;
}

function stabilityLabel(tag: string | null | undefined, t: TFunction): string {
  switch ((tag ?? '').toUpperCase()) {
    case 'GREEN': return t('review.stabilityClear');
    case 'YELLOW': return t('review.stabilityReview');
    case 'RED': return t('review.stabilityConcern');
    default: return t('review.stabilityUnavailable');
  }
}

export interface ProctorStats {
  facePresent: string | null;
  cameraCoverage: string | null;
  tabSwitches: number;
  fullscreenExits: number;
  screenShareStops: number;
  cameraStops: number;
}

/**
 * Stat cells. technical_reports is rarely written, so ratios fall back to the
 * integrity vision telemetry and counts to the raw interrupt, technical and
 * P4 events instead of rendering empty cells.
 */
export function proctorStats(
  technical: TechnicalReport | null,
  integrity: IntegrityReport | null,
  interrupts: InterruptEvent[],
  technicalEvents: TechnicalEvent[],
  proctoringEvents: ProctoringEvent[],
): ProctorStats | null {
  const hasData =
    technical != null || integrity != null || interrupts.length > 0 ||
    technicalEvents.length > 0 || proctoringEvents.length > 0;
  if (!hasData) return null;
  const vision = integrity?.vision_telemetry ?? {};
  const faceRatio =
    toNumber(technical?.face_present_ratio) ??
    toNumber(vision.face_present_ratio) ??
    toNumber(vision.face_in_frame_ratio);
  const coverage = toNumber(technical?.camera_coverage_ratio);
  const reasons = interrupts.flatMap((event) => event.reasons ?? []);
  const byType = countEventsByType(proctoringEvents);
  const count = (techType: string, reason: string, p4Type: string) =>
    Math.max(
      technicalEvents.filter((event) => event.event_type === techType).length,
      reasons.filter((value) => value === reason).length,
      byType.get(p4Type) ?? 0,
    );
  return {
    facePresent: faceRatio == null ? null : formatPercent(faceRatio),
    cameraCoverage: coverage == null ? null : formatPercent(coverage),
    tabSwitches: technical?.tab_switch_count ?? count('tab_hidden', 'tab_hidden', 'tab_hidden'),
    fullscreenExits: technical?.fullscreen_exit_count ?? count('fullscreen_exit', 'fullscreen_exit', 'fullscreen_exit'),
    screenShareStops: technical?.screen_share_stop_count ?? count('screen_share_stopped', 'screen_share_stopped', 'screen_ended'),
    cameraStops: count('camera_stopped', 'camera_stopped', 'camera_ended'),
  };
}
