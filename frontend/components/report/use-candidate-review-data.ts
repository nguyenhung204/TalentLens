'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from '@/lib/i18n';
import { backoffDelay, scheduleWhenVisible } from '@/lib/visibility-poll';
import {
  getTranscriptReview,
  listReports,
  loadCandidateReview,
} from '@/features/reports/api';
import type { ProctoringEvent, TranscriptReview } from '@/types/report-proctoring';
import { normalizeCaptureFlags, normalizeProctoringEvents } from './report-insights';
import { resolveHrBriefing } from '@/lib/hr-briefing';
import type { CvAnalysisResult, HrBriefing } from '@/types/cv-analysis';
import type { JdMatchResult } from '@/types/jd-match';
import type {
  AuditEntry,
  CampaignCandidate,
  Chapter,
  IntegrityReport,
  InterruptEvent,
  SessionConsent,
  SessionDetail,
  TechnicalEvent,
  TechnicalReport,
} from '@/types/report';
import type { CampaignSummary } from '@/features/campaigns/types';

const REPORT_RETRY_INITIAL_MS = 5_000;
const REPORT_RETRY_MAX_MS = 60_000;

export interface ReportState {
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
  /** P4: empty for sessions recorded before round 4. */
  proctoringEvents: ProctoringEvent[];
  captureFlags: string[];
  /** P6: null when the endpoint is unavailable (older gateway). */
  transcriptReview: TranscriptReview | null;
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
  proctoringEvents: [],
  captureFlags: [],
  transcriptReview: null,
};

/**
 * Loads the candidate review bundle. While the session's report is not yet in
 * the ready list, shows "preparing" and refetches with visibility-aware back-off.
 */
export function useCandidateReviewData(
  campaignId: string,
  candidateId: string,
  t: TFunction,
) {
  const [state, setState] = useState<ReportState>(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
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
        const sessionId = resources.candidate.session_id;
        const transcriptReview = sessionId
          ? await getTranscriptReview(sessionId).catch(() => null)
          : null;
        if (cancelled) return;
        const proctoringEvents = normalizeProctoringEvents(
          bundle.proctoringEvents ?? bundle.proctoring_events,
        );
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
          proctoringEvents,
          captureFlags: normalizeCaptureFlags(
            bundle.captureFlags ?? bundle.capture_flags,
            proctoringEvents,
          ),
          transcriptReview,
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

  // Background refetch (after a transcript edit / re-evaluation); the page
  // keeps rendering the current data until the new bundle lands.
  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  return { state, loading, error, setError, reportPending, refresh };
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
      speaker:
        chapter.speaker === 'ai' || chapter.speaker === 'candidate'
          ? chapter.speaker
          : null,
    };
  });
}
