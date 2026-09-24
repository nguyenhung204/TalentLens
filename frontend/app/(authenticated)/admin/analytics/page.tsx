'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { useAnalyticsStore } from '@/stores/analytics-store';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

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
      router.replace('/');
      return;
    }
    setAccessChecked(true);
    fetchAnalytics();
  }, [user, router, fetchAnalytics]);

  // Don't render until access is confirmed
  if (!accessChecked) {
    return null;
  }

  function formatDuration(seconds: number | null | undefined): string {
    if (seconds == null || !Number.isFinite(seconds)) return '-';
    const mins = Math.floor(seconds / 60);
    const secs = Math.round(seconds % 60);
    return `${mins}m ${secs}s`;
  }

  return (
    <div className="space-y-6">
      <h1 className="text-[20px] font-semibold tracking-tight text-foreground">
        {t('analytics.title')}
      </h1>

      {/* Error state */}
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-lg border border-destructive/30 bg-destructive-subtle px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {/* Time-range filter controls */}
      <Card>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* Start Date */}
          <div className="space-y-1">
            <label
              htmlFor="analytics-period-start"
              className="block text-[12px] font-medium uppercase tracking-wide text-muted"
            >
              {t('analytics.periodStart')}
            </label>
            <input
              id="analytics-period-start"
              type="date"
              value={filters.periodStart}
              onChange={(e) => setFilters({ periodStart: e.target.value })}
              className="field-control"
            />
          </div>

          {/* End Date */}
          <div className="space-y-1">
            <label
              htmlFor="analytics-period-end"
              className="block text-[12px] font-medium uppercase tracking-wide text-muted"
            >
              {t('analytics.periodEnd')}
            </label>
            <input
              id="analytics-period-end"
              type="date"
              value={filters.periodEnd}
              onChange={(e) => setFilters({ periodEnd: e.target.value })}
              className="field-control"
            />
          </div>

          {/* Granularity selector */}
          <div className="space-y-1">
            <label
              htmlFor="analytics-granularity"
              className="block text-[12px] font-medium uppercase tracking-wide text-muted"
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
              className="field-control"
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
          </div>
        </div>
      </Card>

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
                  ? `${metrics.averageScore.toFixed(1)} / 10`
                  : '-'
              }
            />
            <MetricCard
              label={t('analytics.avgDuration')}
              value={formatDuration(metrics.averageDuration)}
            />
          </div>
        )
      )}
    </div>
  );
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <Card className="flex flex-col items-center justify-center text-center">
      <span className="text-[28px] font-semibold tabular-nums text-accent">{value}</span>
      <span className="mt-2 text-[13px] text-muted">{label}</span>
    </Card>
  );
}

function MetricsSkeletons() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <Card key={i} className="flex flex-col items-center justify-center gap-2">
          <Skeleton className="h-9 w-20" />
          <Skeleton className="h-4 w-28" />
        </Card>
      ))}
    </div>
  );
}
