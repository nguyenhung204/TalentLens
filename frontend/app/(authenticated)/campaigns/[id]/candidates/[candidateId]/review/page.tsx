'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeft,
  DownloadSimple,
  ShieldCheck,
  SpinnerGap,
} from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';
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

interface CampaignHeader {
  id: string;
  title: string;
}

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
  campaign: CampaignHeader | null;
  session: SessionDetail | null;
  chapters: Chapter[];
  interruptEvents: InterruptEvent[];
  technicalEvents: TechnicalEvent[];
  technicalReport: TechnicalReport | null;
  integrityReport: IntegrityReport | null;
  pipPlaybackUrl: string | null;
  cvAnalysis: CvAnalysisResult | null;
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
  cvAnalysis: null,
  briefing: null,
  consent: null,
  consentUnavailable: false,
  auditEntries: [],
  auditUnavailable: false,
};

interface FetchResult<T> {
  ok: boolean;
  data: T | null;
}

const SKIPPED: FetchResult<never> = { ok: true, data: null };

/**
 * Reads one read model without letting it fail the page. `ok` is kept separate
 * from `data` so the report can say "could not load" instead of implying
 * "nothing was recorded" — the difference matters for consent and audit.
 */
async function readJson<T>(path: string): Promise<FetchResult<T>> {
  try {
    const res = await apiFetch(path);
    if (!res.ok) return { ok: false, data: null };
    const text = await res.text();
    return { ok: true, data: text ? (JSON.parse(text) as T) : null };
  } catch {
    return { ok: false, data: null };
  }
}

/**
 * HR candidate report.
 *
 * Structured as a document with a fixed verdict rail: letterhead, candidate
 * header, then five tabs that move from conclusion (Overview) to evidence
 * (Transcript, Proctoring, CV fit) to provenance (Session log). Every figure is
 * read from stored evaluation / proctoring data — sections with no data say so
 * rather than rendering a plausible-looking zero.
 */
export default function CandidateReviewPage() {
  const { id: campaignId, candidateId } = useParams<{
    id: string;
    candidateId: string;
  }>();
  const { t, locale } = useI18n();

  const [tab, setTab] = useState<ReportTabId>('overview');
  const [state, setState] = useState<ReportState>(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const [campaign, candidates] = await Promise.all([
          readJson<CampaignHeader>(`/campaigns/${campaignId}`),
          readJson<CampaignCandidate[]>(`/campaigns/${campaignId}/candidates`),
        ]);
        if (cancelled) return;

        if (!candidates.ok || !candidates.data) {
          setError(t('review.loadFailed'));
          setLoading(false);
          return;
        }

        const candidate =
          candidates.data.find((row) => row.candidate_id === candidateId) ?? null;
        const sessionId = candidate?.session_id ?? null;

        // The report is assembled from independent read models. Each call is
        // allowed to fail on its own so a lagging audit worker cannot blank the
        // whole page.
        const [session, media, consent, audit] = await Promise.all([
          sessionId
            ? readJson<SessionDetail>(`/history/${sessionId}`)
            : SKIPPED,
          sessionId
            ? readJson<Record<string, unknown>>(`/media/sessions/${sessionId}`)
            : SKIPPED,
          sessionId
            ? readJson<SessionConsent>(`/consents/sessions/${sessionId}`)
            : SKIPPED,
          sessionId
            ? readJson<{ entries: AuditEntry[] }>(`/reports/${sessionId}/audit`)
            : SKIPPED,
        ]);
        if (cancelled) return;

        let cvAnalysis: CvAnalysisResult | null = null;
        if (candidate?.cv_document_id) {
          cvAnalysis = (
            await readJson<CvAnalysisResult>(
              `/cv/${candidate.cv_document_id}/analysis`,
            )
          ).data;
        }
        if (cancelled) return;

        const bundle = media.data ?? {};
        setState({
          candidate,
          campaign: campaign.data,
          session: session.data,
          chapters: normalizeChapters(bundle.chapters),
          interruptEvents: (bundle.interrupt_events as InterruptEvent[]) ?? [],
          technicalEvents: (bundle.technical_events as TechnicalEvent[]) ?? [],
          technicalReport: (bundle.technical_report as TechnicalReport) ?? null,
          integrityReport: (bundle.integrity_report as IntegrityReport) ?? null,
          pipPlaybackUrl: (bundle.pip_playback_url as string) ?? null,
          cvAnalysis,
          briefing: cvAnalysis ? resolveHrBriefing(cvAnalysis) : null,
          consent: consent.data,
          consentUnavailable: !consent.ok,
          auditEntries: audit.data?.entries ?? [],
          auditUnavailable: !audit.ok,
        });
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
    };
  }, [campaignId, candidateId, t]);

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
            case 'interrupts':
              return t('review.statusInterrupts', { count: Number(value) });
            case 'integrity':
              return t('review.statusIntegrityTag', { tag: value });
            case 'alerts':
              return t('review.statusAlerts', { count: Number(value) });
            case 'technical':
              return t('review.statusTechnical', { count: Number(value) });
            case 'system':
              return t('review.statusSystemFailed');
            default:
              return reason;
          }
        })
        .join(' · '),
    [systemStatus.reasons, t],
  );

  /** Left/Right/Home/End move between tabs, as the ARIA tabs pattern expects. */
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
      // Follow focus so the newly selected tab is where the keyboard is.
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
      const res = await apiFetch(`/reports/export/${sessionId}/pdf`);
      if (!res.ok) throw new Error(t('review.exportFailed'));
      const body = (await res.json()) as { download_url?: string };
      if (body.download_url) {
        window.open(body.download_url, '_blank', 'noopener,noreferrer');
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
        <div className="h-14 animate-pulse rounded-lg bg-foreground/5" />
        <div className="h-24 animate-pulse rounded-lg bg-foreground/5" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_300px]">
          <div className="h-72 animate-pulse rounded-lg bg-foreground/5" />
          <div className="h-72 animate-pulse rounded-lg bg-foreground/5" />
        </div>
        <p className="sr-only" aria-live="polite">
          {t('common.loading')}
        </p>
      </div>
    );
  }

  if (!state.candidate) {
    return (
      <div>
        <p className="text-sm text-destructive">{error ?? t('common.notFound')}</p>
        <Link
          href={`/campaigns/${campaignId}`}
          className="mt-2 inline-block text-sm text-accent hover:underline"
        >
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
      {/* Letterhead — identifies the artefact before any judgement appears. */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-2.5">
          <span
            className="flex h-7 w-7 items-center justify-center rounded bg-accent"
            aria-hidden
          >
            <ShieldCheck className="text-white" size={16} />
          </span>
          <span className="text-sm font-semibold tracking-tight text-foreground">
            {t('review.reportTitle')}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <span className="font-report-mono text-xs text-muted">{reportRef}</span>
          <span className="font-report-mono text-xs text-muted">
            {t('review.generatedAt', {
              timestamp: formatDateTime(
                session?.completed_at ?? session?.created_at,
                locale,
              ),
            })}
          </span>
          {candidate.session_id && (
            <button
              type="button"
              onClick={() => void exportPdf()}
              disabled={exportingPdf}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
            >
              {exportingPdf ? (
                <SpinnerGap className="animate-spin" size={14} aria-hidden />
              ) : (
                <DownloadSimple size={14} aria-hidden />
              )}
              {exportingPdf ? t('review.exportingPdf') : t('review.exportPdf')}
            </button>
          )}
        </div>
      </div>

      <div className="pt-6">
        <Link
          href={`/campaigns/${campaignId}`}
          className="inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-accent"
        >
          <ArrowLeft size={13} aria-hidden />
          {t('common.back')}
        </Link>

        <div className="mt-2">
          <Eyebrow>{t('review.title')}</Eyebrow>
          <h1 className="font-report-serif mt-1 text-2xl font-semibold leading-tight tracking-tight text-foreground">
            {candidate.full_name}
          </h1>
          <p className="mt-1.5 text-sm text-muted">
            {candidate.email}
            {state.campaign?.title ? ` · ${state.campaign.title}` : ''}
          </p>
        </div>

        {error && (
          <p className="mt-4 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}

        {!candidate.session_id && (
          <p className="mt-6 rounded-md border border-border bg-surface-raised px-4 py-3 text-sm text-muted">
            {t('review.noSession')}
          </p>
        )}

        {/* Tabs — arrow keys move between them per the ARIA tabs pattern. */}
        <div
          className="mt-6 flex gap-6 overflow-x-auto border-b border-border"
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
              className={`flex shrink-0 items-center gap-1.5 border-b-2 pb-2.5 text-[13px] font-medium transition-colors ${
                tab === id
                  ? 'border-accent text-foreground'
                  : 'border-transparent text-muted hover:text-foreground'
              }`}
            >
              {t(TAB_LABEL_KEY[id] as 'review.tabOverview')}
              {id === 'transcript' && reviewCount > 0 && (
                <span className="rounded-full bg-warning/15 px-1.5 text-[10px] font-medium text-warning">
                  {reviewCount}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="mt-8 grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div
            role="tabpanel"
            id={`report-panel-${tab}`}
            aria-labelledby={`report-tab-${tab}`}
            tabIndex={-1}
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

/** Media returns sentence chapters under two historical key names. */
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
