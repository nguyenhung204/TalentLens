'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeft,
  DownloadSimple,
  Hourglass,
  ShieldCheck,
} from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { backoffDelay, scheduleWhenVisible } from '@/lib/visibility-poll';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
	listReports,
  loadCandidateReview,
  requestCandidateReportPdf,
} from '@/features/reports/api';
import { resolveHrBriefing } from '@/lib/hr-briefing';
import {
  deriveSystemStatus,
  formatDateTime,
  qaNeedsReview,
  reportReference,
} from '@/lib/report-model';
import { Eyebrow } from '@/components/report/primitives';
import { ReportSidebar } from '@/components/report/report-sidebar';
import { TabCvFit } from '@/components/report/tab-cvfit';
import { TabOverview } from '@/components/report/tab-overview';
import { TabProctor } from '@/components/report/tab-proctor';
import { TabSession } from '@/components/report/tab-session';
import { TabTranscript } from '@/components/report/tab-transcript';
import type { CvAnalysisResult, HrBriefing } from '@/types/cv-analysis';
import type { JdMatchResult } from '@/types/jd-match';
import type {
  AuditEntry,
  CampaignCandidate,
  Chapter,
  IntegrityReport,
  InterruptEvent,
  ReportTabId,
  SessionConsent,
  SessionDetail,
  TechnicalEvent,
  TechnicalReport,
} from '@/types/report';
import type { CampaignSummary } from '@/features/campaigns/types';

const REPORT_RETRY_INITIAL_MS = 5_000;
const REPORT_RETRY_MAX_MS = 60_000;

const TAB_IDS: ReportTabId[] = [
  'overview',
  'transcript',
  'proctor',
  'cvfit',
  'session',
];

const TAB_LABEL_KEY: Record<ReportTabId, string> = {
  overview: 'review.tabOverview',
  transcript: 'review.tabTranscript',
  proctor: 'review.tabProctor',
  cvfit: 'review.tabCvFit',
  session: 'review.tabSession',
};

interface ReportState {
  candidate: CampaignCandidate | null;
  campaign: CampaignSummary | null;
  session: SessionDetail | null;
  chapters: Chapter[];
  interruptEvents: InterruptEvent[];
  technicalEvents: TechnicalEvent[];
  technicalReport: TechnicalReport | null;
  integrityReport: IntegrityReport | null;
  pipPlaybackUrl: string | null;
  pipStatus: string | null;
  cvAnalysis: CvAnalysisResult | null;
  jdMatch: JdMatchResult | null;
  briefing: HrBriefing | null;
  consent: SessionConsent | null;
  consentUnavailable: boolean;
  auditEntries: AuditEntry[];
  auditUnavailable: boolean;
}

const EMPTY_STATE: ReportState = {
  candidate: null,
  campaign: null,
  session: null,
  chapters: [],
  interruptEvents: [],
  technicalEvents: [],
  technicalReport: null,
  integrityReport: null,
  pipPlaybackUrl: null,
  pipStatus: null,
  cvAnalysis: null,
  jdMatch: null,
  briefing: null,
  consent: null,
  consentUnavailable: false,
  auditEntries: [],
  auditUnavailable: false,
};

interface CandidateReviewContentProps {
  campaignId: string;
  candidateId: string;
  backHref?: string;
}

export function CandidateReviewContent({
  campaignId,
  candidateId,
  backHref = `/jobs/${campaignId}`,
}: CandidateReviewContentProps) {
  const { t, locale } = useI18n();

  const [tab, setTab] = useState<ReportTabId>('overview');
  const [state, setState] = useState<ReportState>(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [reportPending, setReportPending] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const reportRetryAttemptRef = useRef(0);

  useEffect(() => {
    reportRetryAttemptRef.current = 0;
  }, [campaignId, candidateId]);

  useEffect(() => {
    let cancelled = false;
    let cancelRetry: (() => void) | undefined;

    (async () => {
      try {
        const [readyReports, resources] = await Promise.all([
          listReports(),
          loadCandidateReview(campaignId, candidateId),
        ]);
        if (cancelled) return;

        if (!resources.candidate) {
          setError(t('review.loadFailed'));
          return;
        }
        if (
          resources.candidate.session_id &&
          !readyReports.some(
            (report) => report.session_id === resources.candidate?.session_id,
          )
        ) {
          setReportPending(true);
          // Back off (5s → 60s) and never refetch from a background tab.
          const delay = backoffDelay(reportRetryAttemptRef.current, {
            initialMs: REPORT_RETRY_INITIAL_MS,
            maxMs: REPORT_RETRY_MAX_MS,
          });
          reportRetryAttemptRef.current += 1;
          cancelRetry = scheduleWhenVisible(() => {
            if (!cancelled) setRefreshKey((value) => value + 1);
          }, delay);
          return;
        }

        const bundle = resources.media ?? {};
        const cvAnalysis = resources.cvAnalysis;
        const jdMatch = resources.jdMatch;
        setState({
          candidate: resources.candidate,
          campaign: resources.campaign,
          session: resources.session,
          chapters: normalizeChapters(bundle.chapters),
          interruptEvents: bundle.interrupt_events ?? [],
          technicalEvents: bundle.technical_events ?? [],
          technicalReport: bundle.technical_report ?? null,
          integrityReport: bundle.integrity_report ?? null,
          pipPlaybackUrl: bundle.pip_playback_url ?? null,
          pipStatus: bundle.pip_media?.status ?? null,
          cvAnalysis,
          jdMatch,
          briefing: cvAnalysis ? resolveHrBriefing(cvAnalysis) : null,
          consent: resources.consent.data,
          consentUnavailable: resources.consent.unavailable,
          auditEntries: resources.audit.data?.entries ?? [],
          auditUnavailable: resources.audit.unavailable,
        });
        reportRetryAttemptRef.current = 0;
        setReportPending(false);
        setError(null);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : t('review.loadFailed'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      cancelRetry?.();
    };
  }, [campaignId, candidateId, refreshKey, t]);

  const reviewQuestions = useMemo(
    () => (state.session?.questions ?? []).filter(qaNeedsReview),
    [state.session],
  );
  const reviewCount = reviewQuestions.length;
  const questionCount = (state.session?.questions ?? []).filter(
    (qa) => qa.question_index > 0,
  ).length;

  const systemStatus = useMemo(
    () =>
      deriveSystemStatus(
        state.integrityReport,
        state.technicalReport,
        state.interruptEvents,
        state.session?.status,
      ),
    [state.integrityReport, state.technicalReport, state.interruptEvents, state.session],
  );

  const statusDetail = useMemo(
    () =>
      systemStatus.reasons
        .map((reason) => {
          const [kind, value] = reason.split(':');
          switch (kind) {
            case 'interrupts': return t('review.statusInterrupts', { count: Number(value) });
            case 'integrity': return t('review.statusIntegrityTag', { tag: value });
            case 'alerts': return t('review.statusAlerts', { count: Number(value) });
            case 'technical': return t('review.statusTechnical', { count: Number(value) });
            case 'system': return t('review.statusSystemFailed');
            default: return reason;
          }
        })
        .join(' · '),
    [systemStatus.reasons, t],
  );

  const onTabKeyDown = useCallback((event: React.KeyboardEvent) => {
    const offset =
      event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (offset === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    setTab((current) => {
      const index = TAB_IDS.indexOf(current);
      const nextIndex =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? TAB_IDS.length - 1
            : (index + offset + TAB_IDS.length) % TAB_IDS.length;
      const nextId = TAB_IDS[nextIndex];
      requestAnimationFrame(() => {
        document.getElementById(`report-tab-${nextId}`)?.focus();
      });
      return nextId;
    });
  }, []);

  const exportPdf = useCallback(async () => {
    const sessionId = state.candidate?.session_id;
    if (!sessionId || exportingPdf) return;
    setExportingPdf(true);
    try {
      const result = await requestCandidateReportPdf(sessionId);
      if (result.download_url) {
        window.open(result.download_url, '_blank', 'noopener,noreferrer');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('review.exportFailed'));
    } finally {
      setExportingPdf(false);
    }
  }, [state.candidate?.session_id, exportingPdf, t]);

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-20 w-full" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_300px]">
          <Skeleton className="h-72 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
        <p className="sr-only" aria-live="polite">{t('common.loading')}</p>
      </div>
    );
  }

  if (reportPending) {
    return (
      <div className="mx-auto flex min-h-[420px] max-w-md flex-col items-center justify-center text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent/10 text-accent" aria-hidden>
          <Hourglass size={22} weight="duotone" />
        </span>
        <h1 className="mt-5 text-[20px] font-semibold tracking-tight text-foreground">
          {t('review.reportPreparingTitle')}
        </h1>
        <p className="mt-2 text-[13px] leading-6 text-muted">
          {t('review.reportPreparingDescription')}
        </p>
        <Link href={backHref} className="mt-6 text-[13px] font-medium text-accent hover:underline">
          {t('common.back')}
        </Link>
      </div>
    );
  }

  if (!state.candidate) {
    return (
      <div>
        <p className="text-[13px] text-destructive">{error ?? t('common.notFound')}</p>
        <Link href={backHref} className="mt-2 inline-block text-[13px] text-accent hover:underline">
          {t('common.back')}
        </Link>
      </div>
    );
  }

  const { candidate, session } = state;
  const reportRef = reportReference(
    candidate.session_id,
    session?.completed_at ?? session?.created_at,
  );

  return (
    <div>
      {/* Letterhead */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-2.5">
          <span
            className="flex h-7 w-7 items-center justify-center rounded-md bg-accent"
            aria-hidden
          >
            <ShieldCheck className="text-white" size={15} />
          </span>
          <span className="text-[13px] font-semibold tracking-wide text-foreground">
            {t('review.reportTitle')}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <span className="font-report-mono text-[11px] text-muted">{reportRef}</span>
          <span className="font-report-mono text-[11px] text-muted">
            {t('review.generatedAt', {
              timestamp: formatDateTime(
                session?.completed_at ?? session?.created_at,
                locale,
              ),
            })}
          </span>
          {candidate.session_id && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void exportPdf()}
              disabled={exportingPdf}
              loading={exportingPdf}
              leftIcon={!exportingPdf ? <DownloadSimple size={13} aria-hidden /> : undefined}
            >
              {exportingPdf ? t('review.exportingPdf') : t('review.exportPdf')}
            </Button>
          )}
        </div>
      </div>

      <div className="pt-6">
        <Link
          href={backHref}
          className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-widest text-muted transition-colors hover:text-accent"
        >
          <ArrowLeft size={12} aria-hidden />
          {t('common.back')}
        </Link>

        <div className="mt-3">
          <Eyebrow>{t('review.title')}</Eyebrow>
          <h1 className="font-report-serif mt-1.5 text-[24px] font-semibold leading-tight tracking-tight text-foreground">
            {candidate.full_name}
          </h1>
          <p className="mt-1.5 text-[13px] text-muted">
            {candidate.email}
            {state.campaign?.title ? ` · ${state.campaign.title}` : ''}
          </p>
        </div>

        {error && (
          <p className="mt-4 text-[13px] text-destructive" role="alert">{error}</p>
        )}

        {!candidate.session_id && (
          <p className="mt-6 rounded-md border border-border bg-surface-raised px-4 py-3 text-[13px] text-muted">
            {t('review.noSession')}
          </p>
        )}

        {/* Tab bar */}
        <div
          className="mt-7 flex gap-0 overflow-x-auto border-b border-border"
          role="tablist"
          aria-label={t('review.reportTitle')}
          onKeyDown={onTabKeyDown}
        >
          {TAB_IDS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`report-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`report-panel-${id}`}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              className={`flex shrink-0 items-center gap-1.5 border-b-2 px-4 pb-3 pt-0.5 text-[13px] font-medium transition-colors ${
                tab === id
                  ? 'border-accent text-foreground'
                  : 'border-transparent text-muted hover:text-foreground'
              }`}
            >
              {t(TAB_LABEL_KEY[id] as 'review.tabOverview')}
              {id === 'transcript' && reviewCount > 0 && (
                <span className="rounded-full bg-accent/20 px-1.5 text-[10px] font-medium text-accent">
                  {reviewCount}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Main 2-col layout */}
        <div className="mt-8 grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div
            role="tabpanel"
            id={`report-panel-${tab}`}
            aria-labelledby={`report-tab-${tab}`}
            tabIndex={-1}
            className="max-w-[720px]"
          >
            {tab === 'overview' && (
              <TabOverview
                t={t}
                session={session}
                reviewCount={reviewCount}
                questionCount={questionCount}
              />
            )}
            {tab === 'transcript' && (
              <TabTranscript
                t={t}
                session={session}
                chapters={state.chapters}
                interruptEvents={state.interruptEvents}
                pipPlaybackUrl={state.pipPlaybackUrl}
                pipStatus={state.pipStatus}
                reviewCount={reviewCount}
              />
            )}
            {tab === 'proctor' && (
              <TabProctor
                t={t}
                locale={locale}
                technicalReport={state.technicalReport}
                integrityReport={state.integrityReport}
                interruptEvents={state.interruptEvents}
                technicalEvents={state.technicalEvents}
              />
            )}
            {tab === 'cvfit' && (
              <TabCvFit
                t={t}
                cvAnalysis={state.cvAnalysis}
                jdMatch={state.jdMatch}
                briefing={state.briefing}
                cvDocumentId={candidate.cv_document_id}
                cvFilename={candidate.cv_filename}
              />
            )}
            {tab === 'session' && (
              <TabSession
                t={t}
                locale={locale}
                session={session}
                interruptEvents={state.interruptEvents}
                consent={state.consent}
                consentUnavailable={state.consentUnavailable}
                auditEntries={state.auditEntries}
                auditUnavailable={state.auditUnavailable}
              />
            )}
          </div>

          <ReportSidebar
            t={t}
            session={session}
            integrityReport={state.integrityReport}
            briefing={state.briefing}
            statusKind={systemStatus.kind}
            statusDetail={statusDetail}
            candidateStatus={candidate.status}
          />
        </div>
      </div>
    </div>
  );
}

export default function CandidateReviewPage() {
  const { id: campaignId, candidateId } = useParams<{
    id: string;
    candidateId: string;
  }>();
  return <CandidateReviewContent campaignId={campaignId} candidateId={candidateId} />;
}

function normalizeChapters(raw: unknown): Chapter[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const chapter = entry as Record<string, unknown>;
    return {
      question_index: Number(chapter.question_index ?? 0),
      sentence_index: Number(chapter.sentence_index ?? 0),
      start_ms: Number(chapter.start_ms ?? 0),
      end_ms: Number(chapter.end_ms ?? 0),
      sentence_text: String(chapter.sentence_text ?? chapter.text ?? ''),
    };
  });
}
