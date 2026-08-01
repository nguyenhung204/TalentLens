'use client';

import { Warning } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import {
  formatDateTime,
  formatPercent,
  questionLabel,
  securityAlerts,
  telemetryRows,
  toNumber,
  trustTone,
  trustWeights,
} from '@/lib/report-model';
import type {
  IntegrityReport,
  InterruptEvent,
  TechnicalEvent,
  TechnicalReport,
} from '@/types/report';
import {
  EmptyNote,
  Eyebrow,
  LogRow,
  MetricRow,
  Notice,
  Pill,
  ReportCard,
  SectionTitle,
  StatCell,
} from './primitives';

interface Props {
  t: TFunction;
  locale: string;
  technicalReport: TechnicalReport | null;
  integrityReport: IntegrityReport | null;
  interruptEvents: InterruptEvent[];
  technicalEvents: TechnicalEvent[];
}

/** Event types that mean "something moved", not "something is wrong". */
const WARN_EVENT = /(hidden|exit|stop|lost|fail|blur|away|missing)/i;

/**
 * Tier 3: observable technical signals only. Deliberately framed as machine
 * observations — the disclaimer at the bottom is part of the contract with
 * candidates, not decoration.
 */
export function TabProctor({
  t,
  locale,
  technicalReport,
  integrityReport,
  interruptEvents,
  technicalEvents,
}: Props) {
  const alerts = securityAlerts(integrityReport);
  const weights = trustWeights(integrityReport);
  const trust = toNumber(integrityReport?.final_trust_score);
  const tag = integrityReport?.integrity_tag ?? null;

  const panels: { title: string; rows: ReturnType<typeof telemetryRows> }[] = [
    {
      title: t('review.visionTelemetry'),
      rows: telemetryRows(integrityReport?.vision_telemetry),
    },
    {
      title: t('review.voiceBiometrics'),
      rows: telemetryRows(integrityReport?.voice_biometrics),
    },
    {
      title: t('review.behavioralCadence'),
      rows: telemetryRows(integrityReport?.behavioral_cadence),
    },
  ];

  return (
    <div className="space-y-6">
      <SectionTitle>{t('review.proctorTitle')}</SectionTitle>

      {alerts.length > 0 && (
        <Notice tone="poor">
          <span className="font-medium">{t('review.securityAlerts')}</span>
          <ul className="mt-1 space-y-1">
            {alerts.map((alert, index) => (
              <li key={index}>{alert}</li>
            ))}
          </ul>
        </Notice>
      )}

      {technicalReport ? (
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-5">
          <StatCell
            label={t('review.facePresent')}
            value={formatPercent(technicalReport.face_present_ratio)}
          />
          <StatCell
            label={t('review.cameraCoverage')}
            value={formatPercent(technicalReport.camera_coverage_ratio)}
          />
          <StatCell
            label={t('review.tabSwitches')}
            value={technicalReport.tab_switch_count}
          />
          <StatCell
            label={t('review.fullscreenExits')}
            value={technicalReport.fullscreen_exit_count}
          />
          <StatCell
            label={t('review.screenShareStops')}
            value={technicalReport.screen_share_stop_count}
          />
        </div>
      ) : (
        <EmptyNote>{t('review.noTechnicalReport')}</EmptyNote>
      )}

      {integrityReport ? (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {panels.map((panel) => (
              <ReportCard key={panel.title}>
                <Eyebrow>{panel.title}</Eyebrow>
                <div className="mt-2 space-y-1.5">
                  {panel.rows.length > 0 ? (
                    panel.rows.map((row) => (
                      <MetricRow key={row.key} label={row.label} value={row.value} />
                    ))
                  ) : (
                    <p className="text-[12.5px] text-muted">
                      {t('review.telemetryPending')}
                    </p>
                  )}
                </div>
              </ReportCard>
            ))}
          </div>

          <ReportCard>
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <Eyebrow>{t('review.trustScore')}</Eyebrow>
              <div className="flex items-center gap-2">
                {trust != null && (
                  <span className="font-report-mono text-sm tabular-nums text-foreground">
                    {trust.toFixed(2)}
                  </span>
                )}
                {tag && <Pill tone={trustTone(tag)}>{tag}</Pill>}
              </div>
            </div>
            {weights && (
              <div className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 border-t border-border pt-3 sm:grid-cols-2">
                {Object.entries(weights).map(([key, value]) => (
                  <MetricRow
                    key={key}
                    label={key.replace(/_/g, ' ')}
                    value={String(value)}
                  />
                ))}
              </div>
            )}
            <p className="mt-3 text-xs text-muted">{t('review.trustScoreHint')}</p>
          </ReportCard>
        </>
      ) : (
        <EmptyNote>{t('review.noIntegrityReport')}</EmptyNote>
      )}

      <ReportCard>
        <div className="flex items-baseline justify-between gap-3">
          <Eyebrow>{t('review.interruptEvents')}</Eyebrow>
          <span className="text-xs text-muted">
            {t('review.eventCount', { count: interruptEvents.length })}
          </span>
        </div>
        {interruptEvents.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-muted">{t('review.noInterrupts')}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {interruptEvents.map((event) => (
              <li
                key={event.id}
                className="flex items-start gap-2 text-[12.5px] text-foreground"
              >
                <Warning
                  className="mt-0.5 shrink-0 text-warning"
                  size={14}
                  aria-hidden
                />
                <span>
                  <span className="font-report-mono text-muted">
                    {t('review.attemptShort')} {event.attempt_number} ·{' '}
                    {questionLabel(event.question_index)} ·{' '}
                    {formatDateTime(event.created_at, locale)}
                  </span>
                  {event.reasons.length > 0 && (
                    <span className="text-muted"> — {event.reasons.join(', ')}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </ReportCard>

      {/* Raw media telemetry, presented as a log rather than prose. */}
      <div className="rounded-md border border-foreground/10 bg-foreground/[0.04] p-4">
        <Eyebrow>{t('review.technicalEventLog')}</Eyebrow>
        {technicalEvents.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-muted">
            {t('review.noTechnicalEvents')}
          </p>
        ) : (
          <ul className="mt-3 space-y-2.5">
            {technicalEvents.map((event) => (
              <LogRow
                key={event.id}
                timestamp={formatDateTime(event.created_at, locale)}
                tag={questionLabel(event.question_index)}
                tone={WARN_EVENT.test(event.event_type) ? 'fair' : 'good'}
              >
                {event.event_type}
                {Object.keys(event.value_json ?? {}).length > 0 && (
                  <span className="text-muted">
                    {' '}
                    {JSON.stringify(event.value_json)}
                  </span>
                )}
              </LogRow>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-surface p-4">
        <div>
          <Eyebrow>{t('review.actionTaken')}</Eyebrow>
          <p className="font-report-mono mt-1 text-sm text-foreground">
            {integrityReport?.action_taken ?? 'NONE'}
          </p>
        </div>
        <span className="text-xs text-muted">
          {(integrityReport?.action_taken ?? 'NONE') === 'NONE'
            ? t('review.noAutomaticAction')
            : t('review.flaggedForReview')}
        </span>
      </div>

      <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-muted">
        <Warning className="mt-0.5 shrink-0 text-warning" size={14} aria-hidden />
        <span>
          {technicalReport?.disclaimer ?? t('review.signalsDisclaimer')}
        </span>
      </p>
    </div>
  );
}
