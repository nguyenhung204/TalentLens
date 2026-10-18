'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { ApiRequestError } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { getTranscriptReview, requestReEvaluation } from '@/features/reports/api';
import type { ReEvaluationRun, TranscriptReview } from '@/types/report-proctoring';
import { Notice } from './primitives';

export const RE_EVALUATION_POLL_MS = 5_000;

interface Props {
  t: TFunction;
  sessionId: string;
  review: TranscriptReview | null;
  /** Called when a run finishes so the report reloads the new scores. */
  onCompleted: () => void;
}

type Phase = 'idle' | 'starting' | 'running' | 'completed' | 'failed';

function phaseOf(run: ReEvaluationRun | null): Phase {
  if (!run) return 'idle';
  return run.status;
}

/**
 * "Transcript was edited — re-evaluate" banner with the P6 re-evaluate action.
 * The server rejects a second concurrent run (409); the button is also
 * disabled while a run is starting or running so a double click is a no-op.
 */
export function ReEvaluateBanner({ t, sessionId, review, onCompleted }: Props) {
  const [phase, setPhase] = useState<Phase>(phaseOf(review?.re_evaluation ?? null));
  const [error, setError] = useState<string | null>(review?.re_evaluation?.error_message ?? null);
  const onCompletedRef = useRef(onCompleted);
  useEffect(() => {
    onCompletedRef.current = onCompleted;
  }, [onCompleted]);

  // Re-sync when the report reloads a fresh review (render-time adjustment,
  // https://react.dev/learn/you-might-not-need-an-effect).
  const [syncedReview, setSyncedReview] = useState(review);
  if (syncedReview !== review) {
    setSyncedReview(review);
    setPhase(phaseOf(review?.re_evaluation ?? null));
    setError(review?.re_evaluation?.status === 'failed' ? review.re_evaluation.error_message : null);
  }

  useEffect(() => {
    if (phase !== 'running') return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void getTranscriptReview(sessionId)
        .then((latest) => {
          if (cancelled) return;
          const next = phaseOf(latest.re_evaluation);
          if (next === 'running') return;
          setPhase(next);
          if (next === 'failed') setError(latest.re_evaluation?.error_message ?? null);
          if (next === 'completed') onCompletedRef.current();
        })
        .catch(() => undefined);
    }, RE_EVALUATION_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [phase, sessionId]);

  // A ref, not state: two clicks in the same frame both see the old state.
  const startingRef = useRef(false);
  const start = async () => {
    if (startingRef.current || phase === 'starting' || phase === 'running') return;
    startingRef.current = true;
    setPhase('starting');
    setError(null);
    try {
      await requestReEvaluation(sessionId);
      setPhase('running');
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 409) {
        setPhase('running');
        return;
      }
      setPhase('failed');
      setError(e instanceof Error ? e.message : t('report.reeval.failed'));
    } finally {
      startingRef.current = false;
    }
  };

  const needsReEvaluation = Boolean(review?.needs_re_evaluation);
  if (!needsReEvaluation && phase !== 'running' && phase !== 'starting' && phase !== 'failed') {
    return null;
  }

  const busy = phase === 'starting' || phase === 'running';
  return (
    <div data-testid="re-evaluate-banner" aria-live="polite">
      <Notice tone={phase === 'failed' ? 'poor' : 'fair'}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {busy
              ? t('report.reeval.running')
              : phase === 'failed'
                ? t('report.reeval.failedWithReason', { reason: error ?? t('report.reeval.unknownError') })
                : t('report.reeval.banner')}
          </span>
          {(needsReEvaluation || phase === 'failed') && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void start()}
              disabled={busy}
              loading={busy}
              leftIcon={!busy ? <ArrowsClockwise size={13} aria-hidden /> : undefined}
            >
              {busy ? t('report.reeval.runningShort') : t('report.reeval.action')}
            </Button>
          )}
        </div>
      </Notice>
    </div>
  );
}
