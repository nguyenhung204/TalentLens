'use client';

import { useEffect } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useHistoryStore } from '@/stores/history-store';
import { useI18n } from '@/lib/i18n';
import type { InterviewQAEntry } from '@/types/history';

export default function SessionDetailPage() {
  const params = useParams();
  const sessionId = params.sessionId as string;
  const { t } = useI18n();
  const { currentDetail, isLoading, error, fetchSessionDetail } = useHistoryStore();

  useEffect(() => {
    if (sessionId) {
      fetchSessionDetail(sessionId);
    }
  }, [sessionId, fetchSessionDetail]);

  // Loading skeleton
  if (isLoading) {
    return (
      <div className="max-w-4xl mx-auto space-y-6 px-4 sm:px-0" aria-busy="true" aria-label={t('common.loading')}>
        {/* Title skeleton */}
        <div className="h-8 w-64 animate-pulse motion-reduce:animate-none rounded-lg bg-foreground/10" />
        {/* Summary cards skeleton */}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-xl border border-foreground/10 bg-white/5 p-4">
              <div className="h-4 w-20 animate-pulse motion-reduce:animate-none rounded bg-foreground/10 mb-2" />
              <div className="h-6 w-16 animate-pulse motion-reduce:animate-none rounded bg-foreground/10" />
            </div>
          ))}
        </div>
        {/* Question cards skeleton */}
        <div className="space-y-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="rounded-xl border border-foreground/10 bg-white/5 p-5 space-y-3">
              <div className="h-5 w-3/4 animate-pulse motion-reduce:animate-none rounded bg-foreground/10" />
              <div className="h-4 w-full animate-pulse motion-reduce:animate-none rounded bg-foreground/10" />
              <div className="h-4 w-5/6 animate-pulse motion-reduce:animate-none rounded bg-foreground/10" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 404 / session not found
  if (error || !currentDetail) {
    return (
      <div className="max-w-4xl mx-auto text-center py-16 px-4 sm:px-0">
        <p className="text-foreground/60 text-lg mb-4">
          {t('history.detail.notFound')}
        </p>
        <Link
          href="/dashboard"
          className="text-sm text-accent hover:text-accent/80 transition-colors motion-reduce:transition-none"
        >
          ← {t('common.back')}
        </Link>
      </div>
    );
  }

  const { overall_score, duration_seconds, questions, status } = currentDetail;

  return (
    <div className="max-w-4xl mx-auto space-y-6 px-4 sm:px-0">
      {/* Page title */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-bold text-foreground">
          {t('history.detail.title')}
        </h1>
        <Link
          href="/dashboard"
          className="text-sm text-accent hover:text-accent/80 transition-colors"
        >
          ← {t('common.back')}
        </Link>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {/* Overall Score */}
        <div className="rounded-xl border border-foreground/10 bg-white/5 p-4">
          <p className="text-xs font-medium text-foreground/60 mb-1">
            {t('history.detail.overallScore')}
          </p>
          <p className="text-xl font-bold text-foreground">
            {overall_score != null ? `${overall_score}%` : '—'}
          </p>
        </div>

        {/* Duration */}
        <div className="rounded-xl border border-foreground/10 bg-white/5 p-4">
          <p className="text-xs font-medium text-foreground/60 mb-1">
            {t('history.duration')}
          </p>
          <p className="text-xl font-bold text-foreground">
            {duration_seconds != null ? formatDuration(duration_seconds) : '—'}
          </p>
        </div>

        {/* Total Questions */}
        <div className="rounded-xl border border-foreground/10 bg-white/5 p-4">
          <p className="text-xs font-medium text-foreground/60 mb-1">
            {t('history.detail.totalQuestions')}
          </p>
          <p className="text-xl font-bold text-foreground">
            {questions.length}
          </p>
        </div>

        {/* Completion Status */}
        <div className="rounded-xl border border-foreground/10 bg-white/5 p-4">
          <p className="text-xs font-medium text-foreground/60 mb-1">
            {t('history.detail.completionStatus')}
          </p>
          <SessionStatusBadge status={status} />
        </div>
      </div>

      {/* Per-question breakdown */}
      <section className="space-y-4">
        {questions.map((qa) => (
          <QuestionCard key={qa.id} qa={qa} t={t} />
        ))}
      </section>
    </div>
  );
}

function QuestionCard({ qa, t }: { qa: InterviewQAEntry; t: (key: string) => string }) {
  return (
    <div className="rounded-xl border border-foreground/10 bg-white/5 p-5 space-y-4">
      {/* Question header with score */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1">
          <span className="text-xs font-medium text-foreground/50 uppercase tracking-wider">
            {t('history.detail.question')} {qa.question_index + 1}
          </span>
          <p className="text-foreground font-medium mt-1">
            {qa.question_text}
          </p>
        </div>
        {qa.score != null && (
          <span className="shrink-0 inline-flex items-center rounded-full border border-accent/30 bg-accent/10 px-3 py-1 text-sm font-semibold text-accent">
            {qa.score}%
          </span>
        )}
      </div>

      {/* Answer */}
      <div>
        <span className="text-xs font-medium text-foreground/50 uppercase tracking-wider">
          {t('history.detail.answer')}
        </span>
        <p className="text-foreground/80 mt-1 whitespace-pre-wrap leading-relaxed">
          {qa.answer_text || t('history.detail.noAnswer')}
        </p>
      </div>

      {/* Feedback */}
      <div>
        <span className="text-xs font-medium text-foreground/50 uppercase tracking-wider">
          {t('history.detail.feedback')}
        </span>
        <div className="text-foreground/70 mt-1 text-sm leading-relaxed">
          {qa.feedback ? (
            <p className="whitespace-pre-wrap">
              {typeof qa.feedback === 'string'
                ? qa.feedback
                : (qa.feedback as Record<string, unknown>).text
                  ? String((qa.feedback as Record<string, unknown>).text)
                  : JSON.stringify(qa.feedback, null, 2)}
            </p>
          ) : (
            <p className="text-foreground/40 italic">{t('history.detail.noFeedback')}</p>
          )}
        </div>
      </div>
    </div>
  );
}

function SessionStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    completed: 'text-green-400',
    in_progress: 'text-blue-400',
    cancelled: 'text-red-400',
    pending: 'text-yellow-400',
  };

  const className = styles[status] ?? 'text-foreground/60';

  return (
    <p className={`text-lg font-bold capitalize ${className}`}>
      {status.replace(/_/g, ' ')}
    </p>
  );
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${secs}s`;
}
