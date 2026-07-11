'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { useAnalyticsStore } from '@/stores/analytics-store';

export default function AnalyticsPage() {
  const router = useRouter();
  const { t } = useI18n();
  const { user } = useAuthStore();
  const { metrics, isLoading, error, filters, fetchAnalytics, setFilters } =
    useAnalyticsStore();

  const [accessChecked, setAccessChecked] = useState(false);

  // Check admin role on mount; redirect non-admin users
  useEffect(() => {
    if (!user || !user.roles.includes('admin')) {
      router.replace('/dashboard');
      return;
    }
    setAccessChecked(true);
    fetchAnalytics();
  }, [user, router, fetchAnalytics]);

  // Don't render until access is confirmed
  if (!accessChecked) {
    return null;
  }

  function formatDuration(seconds: number): string {
    const mins = Math.floor(seconds / 60);
    const secs = Math.round(seconds % 60);
    return `${mins}m ${secs}s`;
  }

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-2xl font-bold text-foreground mb-6">
        {t('analytics.title')}
      </h1>

      {/* Error state */}
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400"
        >
          {error}
        </div>
      )}

      {/* Time-range filter controls */}
      <div className="mb-6 rounded-xl border border-foreground/10 bg-white/5 p-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* Start Date */}
          <div className="space-y-1">
            <label
              htmlFor="analytics-period-start"
              className="block text-sm font-medium text-foreground/80"
            >
              {t('analytics.periodStart')}
            </label>
            <input
              id="analytics-period-start"
              type="date"
              value={filters.periodStart}
              onChange={(e) => setFilters({ periodStart: e.target.value })}
              className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
                focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
                transition-colors"
            />
          </div>

          {/* End Date */}
          <div className="space-y-1">
            <label
              htmlFor="analytics-period-end"
              className="block text-sm font-medium text-foreground/80"
            >
              {t('analytics.periodEnd')}
            </label>
            <input
              id="analytics-period-end"
              type="date"
              value={filters.periodEnd}
              onChange={(e) => setFilters({ periodEnd: e.target.value })}
              className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
                focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
                transition-colors"
            />
          </div>

          {/* Granularity selector */}
          <div className="space-y-1">
            <label
              htmlFor="analytics-granularity"
              className="block text-sm font-medium text-foreground/80"
            >
              {t('analytics.granularity')}
            </label>
            <select
              id="analytics-granularity"
              value={filters.granularity}
              onChange={(e) =>
                setFilters({
                  granularity: e.target.value as 'daily' | 'weekly' | 'monthly',
                })
              }
              className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
                focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
                transition-colors"
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
          </div>
        </div>
      </div>

      {/* Metrics cards */}
      {isLoading ? (
        <MetricsSkeletons />
      ) : (
        metrics && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              label={t('analytics.totalSessions')}
              value={String(metrics.totalSessions)}
            />
            <MetricCard
              label={t('analytics.completedSessions')}
              value={String(metrics.completedSessions)}
            />
            <MetricCard
              label={t('analytics.avgScore')}
              value={
                metrics.averageScore != null
                  ? `${metrics.averageScore.toFixed(1)}%`
                  : '—'
              }
            />
            <MetricCard
              label={t('analytics.avgDuration')}
              value={formatDuration(metrics.averageDurationSeconds)}
            />
          </div>
        )
      )}
    </div>
  );
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-foreground/10 bg-white/5 p-6 flex flex-col items-center justify-center">
      <span className="text-3xl font-bold text-accent">{value}</span>
      <span className="mt-2 text-sm text-foreground/60">{label}</span>
    </div>
  );
}

function MetricsSkeletons() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <div
          key={i}
          className="rounded-xl border border-foreground/10 bg-white/5 p-6 flex flex-col items-center justify-center animate-pulse motion-reduce:animate-none"
        >
          <div className="h-9 w-20 rounded bg-foreground/10" />
          <div className="mt-2 h-4 w-28 rounded bg-foreground/10" />
        </div>
      ))}
    </div>
  );
}
