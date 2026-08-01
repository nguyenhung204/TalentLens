'use client';

import {
  Camera,
  CheckCircle,
  Circle,
  Eye,
  Lock,
  Microphone,
  Monitor,
  Sparkle,
  XCircle,
} from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { buildTimeline, formatDateTime, sortAuditEntries } from '@/lib/report-model';
import type {
  AuditEntry,
  InterruptEvent,
  SessionConsent,
  SessionDetail,
} from '@/types/report';
import { EmptyNote, Eyebrow, MetricRow, ReportCard, SectionTitle } from './primitives';

interface Props {
  t: TFunction;
  locale: string;
  session: SessionDetail | null;
  interruptEvents: InterruptEvent[];
  consent: SessionConsent | null;
  consentUnavailable: boolean;
  auditEntries: AuditEntry[];
  auditUnavailable: boolean;
}

/**
 * Tier 5: provenance. What happened when, what the candidate agreed to, and who
 * has opened this report. This is the tab that answers "can we defend this
 * decision", so absent data is stated rather than hidden.
 */
export function TabSession({
  t,
  locale,
  session,
  interruptEvents,
  consent,
  consentUnavailable,
  auditEntries,
  auditUnavailable,
}: Props) {
  const timeline = buildTimeline(session, interruptEvents);
  const audit = sortAuditEntries(auditEntries);

  const consentItems: { key: string; label: string; granted: boolean; icon: typeof Camera }[] =
    consent
      ? [
          { key: 'mic', label: t('review.consentMic'), granted: consent.mic, icon: Microphone },
          {
            key: 'camera',
            label: t('review.consentCamera'),
            granted: consent.camera,
            icon: Camera,
          },
          {
            key: 'screen',
            label: t('review.consentScreen'),
            granted: consent.screen,
            icon: Monitor,
          },
          {
            key: 'llm',
            label: t('review.consentLlm'),
            granted: consent.llm_processing,
            icon: Sparkle,
          },
        ]
      : [];

  return (
    <div className="space-y-6">
      <SectionTitle>{t('review.sessionLogTitle')}</SectionTitle>

      <ReportCard>
        <Eyebrow>{t('review.sessionTimeline')}</Eyebrow>
        {timeline.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-muted">{t('review.noTimeline')}</p>
        ) : (
          <ol className="mt-3">
            {timeline.map((entry, index) => (
              <li
                key={`${entry.labelKey}-${entry.timestamp}-${index}`}
                className="flex gap-3 border-l border-border pb-3 pl-4 last:border-transparent last:pb-0"
                style={{ marginLeft: 3 }}
              >
                <Circle
                  className="-ml-[22px] mt-1 shrink-0 text-muted"
                  size={10}
                  weight="fill"
                  aria-hidden
                />
                <p className="text-[12.5px] text-foreground">
                  <span className="font-report-mono text-muted">
                    {formatDateTime(entry.timestamp, locale)}
                  </span>{' '}
                  {t(entry.labelKey as 'review.timelineStarted')}
                  {entry.detail && (
                    <span className="text-muted"> — {entry.detail}</span>
                  )}
                </p>
              </li>
            ))}
          </ol>
        )}
        {session && (
          <div className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 border-t border-border pt-3 sm:grid-cols-2">
            <MetricRow
              label={t('review.attempt')}
              value={`${session.attempt_count ?? 0}/${session.max_attempts ?? 0}`}
            />
            <MetricRow label={t('review.sessionStatus')} value={session.status} />
          </div>
        )}
      </ReportCard>

      <ReportCard>
        <Eyebrow>{t('review.consentRecorded')}</Eyebrow>
        {consent ? (
          <>
            <ul className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {consentItems.map((item) => {
                const Icon = item.icon;
                const StateIcon = item.granted ? CheckCircle : XCircle;
                return (
                  <li
                    key={item.key}
                    className="flex items-center gap-1.5 text-[12.5px] text-foreground"
                  >
                    <StateIcon
                      className={item.granted ? 'text-success' : 'text-destructive'}
                      size={14}
                      weight="fill"
                      aria-hidden
                    />
                    <Icon className="text-muted" size={13} aria-hidden />
                    {item.label}
                    <span className="sr-only">
                      {item.granted ? t('review.consentGranted') : t('review.consentDenied')}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2.5 text-xs text-muted">
              {t('review.consentAcceptedAt', {
                timestamp: formatDateTime(consent.accepted_at, locale),
              })}{' '}
              ·{' '}
              {t('review.consentRetention', { days: consent.retention_days })}
            </p>
          </>
        ) : (
          <p className="mt-2 text-[12.5px] text-muted">
            {consentUnavailable
              ? t('review.consentUnavailable')
              : t('review.noConsent')}
          </p>
        )}
      </ReportCard>

      <ReportCard>
        <div className="flex items-center gap-1.5">
          <Lock className="text-muted" size={13} aria-hidden />
          <Eyebrow>{t('review.auditTrail')}</Eyebrow>
        </div>
        {auditUnavailable ? (
          <p className="mt-2 text-[12.5px] text-muted">{t('review.auditUnavailable')}</p>
        ) : audit.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-muted">{t('review.noAudit')}</p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {audit.map((entry, index) => (
              <li
                key={`${entry.created_at}-${entry.actor}-${index}`}
                className="flex items-center gap-2 text-[12.5px] text-foreground"
              >
                <Eye className="shrink-0 text-muted" size={13} aria-hidden />
                <span className="font-report-mono text-muted">
                  {formatDateTime(entry.created_at, locale)}
                </span>
                <span className="truncate">{entry.actor}</span>
                <span className="text-muted">— {entry.action}</span>
              </li>
            ))}
          </ul>
        )}
      </ReportCard>

      {!session && <EmptyNote>{t('review.noSession')}</EmptyNote>}
    </div>
  );
}
