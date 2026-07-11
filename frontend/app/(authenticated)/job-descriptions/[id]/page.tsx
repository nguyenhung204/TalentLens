'use client';

import { useEffect } from 'react';
import { useParams } from 'next/navigation';
import { useJdStore } from '@/stores/jd-store';
import { useI18n } from '@/lib/i18n';
import { SpinnerGap } from '@phosphor-icons/react';

export default function JobDescriptionDetailPage() {
  const params = useParams();
  const id = params.id as string;
  const { t } = useI18n();
  const { currentDescription, isLoading, error, fetchDescription } = useJdStore();

  useEffect(() => {
    if (id) {
      fetchDescription(id);
    }
  }, [id, fetchDescription]);

  if (isLoading) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label={t('common.loading')}>
        {/* Title skeleton */}
        <div className="h-8 w-64 animate-pulse motion-reduce:animate-none rounded-lg bg-foreground/10" />
        {/* Status badge skeleton */}
        <div className="h-6 w-28 animate-pulse motion-reduce:animate-none rounded-full bg-foreground/10" />
        {/* Description text skeleton */}
        <div className="space-y-3">
          <div className="h-4 w-full animate-pulse motion-reduce:animate-none rounded bg-foreground/10" />
          <div className="h-4 w-full animate-pulse motion-reduce:animate-none rounded bg-foreground/10" />
          <div className="h-4 w-3/4 animate-pulse motion-reduce:animate-none rounded bg-foreground/10" />
          <div className="h-4 w-5/6 animate-pulse motion-reduce:animate-none rounded bg-foreground/10" />
        </div>
        {/* Competencies section skeleton */}
        <div className="h-6 w-40 animate-pulse motion-reduce:animate-none rounded-lg bg-foreground/10" />
        <div className="flex flex-wrap gap-2">
          <div className="h-8 w-24 animate-pulse motion-reduce:animate-none rounded-full bg-foreground/10" />
          <div className="h-8 w-32 animate-pulse motion-reduce:animate-none rounded-full bg-foreground/10" />
          <div className="h-8 w-20 animate-pulse motion-reduce:animate-none rounded-full bg-foreground/10" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-red-500/30 bg-red-500/10 px-6 py-4 text-sm text-red-400"
      >
        {error}
      </div>
    );
  }

  if (!currentDescription) {
    return (
      <div className="text-center text-foreground/60 py-12">
        {t('common.notFound')}
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      {/* Header: title and status badge */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-bold text-foreground">
          {currentDescription.title}
        </h1>
        <StatusBadge status={currentDescription.analysis_status} t={t} />
      </div>

      {/* Full description text */}
      <section>
        <h2 className="text-sm font-medium text-foreground/60 mb-2">
          {t('jd.description')}
        </h2>
        <div className="rounded-xl border border-foreground/10 bg-white/5 p-5">
          <p className="text-foreground/90 whitespace-pre-wrap leading-relaxed">
            {currentDescription.description_text}
          </p>
        </div>
      </section>

      {/* Competencies section — only shown when analysis is completed */}
      {currentDescription.analysis_status === 'completed' && currentDescription.competencies && (
        <section>
          <h2 className="text-sm font-medium text-foreground/60 mb-3">
            {t('jd.detail.competencies')}
          </h2>
          <CompetenciesDisplay competencies={currentDescription.competencies} />
        </section>
      )}

      {/* Analyzing indicator */}
      {currentDescription.analysis_status === 'analyzing' && (
        <div className="flex items-center gap-2 text-sm text-foreground/60">
          <SpinnerGap
            size={16}
            className="animate-spin motion-reduce:animate-none text-accent"
            aria-hidden="true"
          />
          {t('jd.analyzing')}
        </div>
      )}

      {/* Back link */}
      <div className="pt-4">
        <a
          href="/job-descriptions"
          className="text-sm text-accent hover:text-accent/80 transition-colors"
        >
          ← {t('common.back')}
        </a>
      </div>
    </div>
  );
}

function StatusBadge({ status, t }: { status: string; t: (key: string) => string }) {
  const styles: Record<string, string> = {
    pending: 'border-yellow-500/30 bg-yellow-500/10 text-yellow-400',
    analyzing: 'border-blue-500/30 bg-blue-500/10 text-blue-400',
    completed: 'border-green-500/30 bg-green-500/10 text-green-400',
    failed: 'border-red-500/30 bg-red-500/10 text-red-400',
  };

  const labels: Record<string, string> = {
    pending: t('jd.detail.status.pending'),
    analyzing: t('jd.analyzing'),
    completed: t('jd.completed'),
    failed: t('jd.detail.status.failed'),
  };

  const style = styles[status] ?? 'border-foreground/20 bg-foreground/5 text-foreground/60';
  const label = labels[status] ?? status;

  return (
    <span
      className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium ${style}`}
    >
      {label}
    </span>
  );
}

function CompetenciesDisplay({ competencies }: { competencies: Record<string, unknown> }) {
  // Competencies may be an object with keys as categories or an array-like structure
  // Handle both { skills: [...], requirements: [...] } or flat array patterns
  const entries = Object.entries(competencies);

  if (entries.length === 0) {
    return null;
  }

  return (
    <div className="space-y-4">
      {entries.map(([category, items]) => (
        <div key={category}>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground/50 mb-2">
            {category}
          </h3>
          {Array.isArray(items) ? (
            <div className="flex flex-wrap gap-2">
              {items.map((item, index) => (
                <span
                  key={index}
                  className="rounded-full border border-foreground/10 bg-white/5 px-3 py-1 text-sm text-foreground/80"
                >
                  {typeof item === 'string' ? item : JSON.stringify(item)}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-sm text-foreground/70">
              {typeof items === 'string' ? items : JSON.stringify(items)}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
