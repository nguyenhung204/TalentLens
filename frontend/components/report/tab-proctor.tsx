'use client';

import { Warning } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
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
import { EmptyNote, Eyebrow, LogRow, MetricRow, Notice, Pill, ReportCard, SectionTitle, StatCell } from './primitives';

interface Props {
  t: TFunction;
  locale: string;
  technicalReport: TechnicalReport | null;
  integrityReport: IntegrityReport | null;
  interruptEvents: InterruptEvent[];
  technicalEvents: TechnicalEvent[];
}

type SignalKind = 'count' | 'duration' | 'percent' | 'voiceStatus';
type SignalField = { key: string; labelKey: string; kind: SignalKind };

const VISION_FIELDS: SignalField[] = [
  { key: 'looking_away_ms', labelKey: 'review.signalLookingAway', kind: 'duration' },
  { key: 'face_present_ratio', labelKey: 'review.signalFacePresent', kind: 'percent' },
  { key: 'face_in_frame_ratio', labelKey: 'review.signalFaceInFrame', kind: 'percent' },
  { key: 'face_missing_events', labelKey: 'review.signalFaceMissing', kind: 'count' },
  { key: 'multiple_faces_events', labelKey: 'review.signalMultipleFaces', kind: 'count' },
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
}: Props) {
  const alerts = securityAlerts(integrityReport);
  const needsReview = alerts.length > 0 || interruptEvents.length > 0 ||
    (integrityReport?.integrity_tag != null && integrityReport.integrity_tag.toUpperCase() !== 'GREEN');
  const scorecard = integrityReport?.scorecard ?? {};
  const signalScores = [
    { label: t('review.signalVoiceConsistency'), value: toNumber(scorecard.voice_score) },
    { label: t('review.signalAnswerRhythm'), value: toNumber(scorecard.cadence_score) },
    { label: t('review.signalCameraObservation'), value: toNumber(scorecard.vision_score) },
  ].filter((signal): signal is { label: string; value: number } => signal.value != null);
  const trust = toNumber(integrityReport?.final_trust_score);

  return (
    <div className="space-y-6">
      <SectionTitle>{t('review.proctorTitle')}</SectionTitle>

      <Notice tone={needsReview ? 'fair' : 'good'}>
        <span className="font-medium">
          {needsReview ? t('review.conditionsReview') : t('review.conditionsClear')}
        </span>
        <p className="mt-1">{t('review.conditionsHint')}</p>
      </Notice>

      {integrityReport ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <SignalPanel title={t('review.cameraObservations')} rows={signalRows(integrityReport.vision_telemetry, VISION_FIELDS, t)} t={t} />
          <SignalPanel title={t('review.voiceObservations')} rows={signalRows(integrityReport.voice_biometrics, VOICE_FIELDS, t)} t={t} />
          <SignalPanel title={t('review.answerObservations')} rows={signalRows(integrityReport.behavioral_cadence, CADENCE_FIELDS, t)} t={t} />
        </div>
      ) : (
        <EmptyNote>{t('review.noIntegrityReport')}</EmptyNote>
      )}

      {technicalReport ? (
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-4">
          <StatCell label={t('review.facePresent')} value={formatPercent(technicalReport.face_present_ratio)} />
          <StatCell label={t('review.cameraCoverage')} value={formatPercent(technicalReport.camera_coverage_ratio)} />
          <StatCell label={t('review.tabSwitches')} value={technicalReport.tab_switch_count} />
          <StatCell label={t('review.screenShareStops')} value={technicalReport.screen_share_stop_count} />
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
                  question: questionLabel(event.question_index),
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
              <LogRow key={event.id} timestamp={formatDateTime(event.created_at, locale)} tag={questionLabel(event.question_index)} tone="fair">
                {eventLabel(event.event_type, t)}
              </LogRow>
            ))}
          </ul>
        </ReportCard>
      )}

      <p className="text-[12px] italic leading-relaxed text-muted">{t('review.conditionsDisclaimer')}</p>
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

function signalValue(value: unknown, kind: SignalKind, t: TFunction): string {
  if (kind === 'duration') return formatMs(toNumber(value) ?? 0);
  if (kind === 'percent') return formatPercent(toNumber(value));
  if (kind === 'voiceStatus') {
    const status = String(value).toUpperCase();
    if (status.includes('INSUFFICIENT_AUDIO')) return t('review.voiceNotEnoughAudio');
    if (status === 'READY' || status === 'OK') return t('review.voiceCheckComplete');
    return t('review.signalUnavailable');
  }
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
