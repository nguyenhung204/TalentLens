'use client';

import { Warning } from '@phosphor-icons/react';
import { sessionDurationSeconds } from './report-insights';
import type { TFunction } from '@/lib/i18n';
import {
  fitLevel,
  fitBandTone,
  formatDuration,
  readExecutiveSummary,
  toNumber,
  trustTone,
} from '@/lib/report-model';
import type { HrBriefing } from '@/types/cv-analysis';
import type { IntegrityReport, SessionDetail, SystemStatusKind } from '@/types/report';
import { DecisionPanel } from './decision-panel';
import { Eyebrow, FitMeter, MetricRow, Pill, ScoreBar, TONE_DOT } from './primitives';

interface Props {
  t: TFunction;
  locale: string;
  session: SessionDetail | null;
  integrityReport: IntegrityReport | null;
  briefing: HrBriefing | null;
  statusKind: SystemStatusKind;
  statusDetail: string;
  candidateStatus: string;
}

/**
 * Persistent verdict rail. Visible on every tab so the headline numbers never
 * scroll out of reach while HR is reading evidence.
 */
export function ReportSidebar({
  t,
  locale,
  session,
  integrityReport,
  briefing,
  statusKind,
  statusDetail,
  candidateStatus,
}: Props) {
  const summary = readExecutiveSummary(session);
  const fit = fitLevel(session?.overall_score);
  const trust = toNumber(integrityReport?.final_trust_score);
  const tag = integrityReport?.integrity_tag ?? null;
  const recommendation = String(briefing?.hire_recommendation ?? '');

  const statusTone =
    statusKind === 'attention' ? 'fair' : statusKind === 'clear' ? 'good' : 'neutral';

  return (
    <aside className="lg:sticky lg:top-6 lg:self-start">
      <div className="rounded-lg border border-border bg-surface p-5">
        {/* Fit with this campaign's JD: a band, never a number */}
        <Eyebrow>{t('fit.title')}</Eyebrow>
        <div className="mt-2.5 flex items-center gap-2.5">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${TONE_DOT[fitBandTone(fit)]}`}
            aria-hidden
          />
          <span className="font-report-serif text-[22px] font-semibold leading-tight text-foreground">
            {fit ? t(`fit.level.${fit}`) : t('review.ratingPending')}
          </span>
        </div>
        <div className="mt-3">
          <FitMeter level={fit} />
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-muted">{t('fit.hint')}</p>
        {recommendation && (
          <p className="mt-1.5 text-[11px] text-muted">
            {t('review.cvDecisionShort')}:{' '}
            {t(`cvAnalysis.rec.${recommendation}` as 'cvAnalysis.rec.interview')}
          </p>
        )}
      </div>

      {/* The decision sits right under the fit, before the technical details. */}
      {session?.id && <DecisionPanel t={t} locale={locale} sessionId={session.id} />}

      <div className="mt-3 rounded-lg border border-border bg-surface p-5">

        {/* Integrity trust */}
        <div className="space-y-4">
          <div>
            <div className="flex items-baseline justify-between">
              <span className="text-[11px] text-muted">{t('review.trustScore')}</span>
              <span className="font-report-mono text-[13px] font-medium tabular-nums text-foreground">
                {trust != null ? trust.toFixed(2) : '-'}
                {tag ? ` · ${tag}` : ''}
              </span>
            </div>
            <div className="mt-2">
              {/* Trust stored 0–1; bar shares the 0–10 scale */}
              <ScoreBar value={(trust ?? 0) * 10} tone={trustTone(tag)} />
            </div>
          </div>
        </div>

        {/* System status */}
        <div className="mt-5 border-t border-border pt-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[11px] text-muted">{t('review.systemStatus')}</span>
            <Pill tone={statusTone}>
              {statusKind === 'attention'
                ? t('review.statusAttention')
                : statusKind === 'processing'
                  ? t('review.statusProcessing')
                  : t('review.statusClear')}
            </Pill>
          </div>
          {statusDetail && (
            <p className="mt-1.5 text-[11px] text-muted">{statusDetail}</p>
          )}
        </div>

        {/* Metadata */}
        <dl className="mt-5 space-y-2 border-t border-border pt-4">
          <MetricRow
            asDefinition
            label={t('review.duration')}
            value={formatDuration(sessionDurationSeconds(session))}
          />
          <MetricRow
            asDefinition
            label={t('review.attempt')}
            value={`${session?.attempt_count ?? 0}/${session?.max_attempts ?? 0}`}
          />
          <MetricRow
            asDefinition
            label={t('review.language')}
            value={(session?.language_preference ?? '-').toUpperCase()}
          />
          <MetricRow
            asDefinition
            label={t('review.sessionStatus')}
            value={session?.status ?? '-'}
          />
          <MetricRow
            asDefinition
            label={t('review.candidateStatus')}
            value={candidateStatus.replace(/_/g, ' ')}
          />
        </dl>

        {summary.needsReview && (
          <div className="mt-5 flex items-start gap-2 border-t border-border pt-4">
            <Warning className="mt-0.5 shrink-0 text-warning" size={13} aria-hidden />
            <p className="text-[11px] text-muted">{t('review.sidebarReviewHint')}</p>
          </div>
        )}
      </div>

      <p className="mt-3 px-1 text-[12px] leading-relaxed text-muted">
        {t('review.decisionDisclaimer')}
      </p>
    </aside>
  );
}
