'use client';

import { useEffect } from 'react';
import { useI18n, type TFunction } from '@/lib/i18n';
import { useAnalyticsStore } from '@/stores/analytics-store';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner, PageHeader } from '@/components/admin/admin-ui';

/**
 * Shown for an average that has no data (no completed session in range).
 * Plain hyphen, per the zero-em-dash UI rule.
 */
const NO_DATA = '-';

/** Localized duration, e.g. "3 phút 5 giây" / "3m 5s". */
function formatDuration(seconds: number | null | undefined, t: TFunction): string {
  if (seconds == null || !Number.isFinite(seconds)) return NO_DATA;
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return t('admin.analytics.duration', { minutes: mins, seconds: secs });
}

/** Access is enforced once by the admin layout (AdminGuard); no per-page check. */
export default function AnalyticsPage() {
  const { t } = useI18n();
  const { metrics, isLoading, error, filters, fetchAnalytics, setFilters } =
    useAnalyticsStore();
  const rangeValid = Boolean(
    filters.periodStart && filters.periodEnd && filters.periodStart <= filters.periodEnd,
  );

  useEffect(() => {
    void fetchAnalytics();
  }, [fetchAnalytics]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('analytics.title')}
        subtitle={t('admin.analytics.subtitle')}
        actions={
          <Button
            size="sm"
            variant="secondary"
            disabled={!rangeValid}
            loading={isLoading}
            onClick={() => void fetchAnalytics()}
          >
            {t('admin.common.refresh')}
          </Button>
        }
      />

      {error && <ErrorBanner message={error} onRetry={() => void fetchAnalytics()} />}

      <Card>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
              max={filters.periodEnd || undefined}
              aria-invalid={!rangeValid || undefined}
              aria-describedby={!rangeValid ? 'analytics-range-error' : undefined}
              onChange={(e) => setFilters({ periodStart: e.target.value })}
              className="field-control"
            />
          </div>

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
              min={filters.periodStart || undefined}
              aria-invalid={!rangeValid || undefined}
              aria-describedby={!rangeValid ? 'analytics-range-error' : undefined}
              onChange={(e) => setFilters({ periodEnd: e.target.value })}
              className="field-control"
            />
          </div>
        </div>
        {!rangeValid && (
          <p id="analytics-range-error" role="alert" className="mt-3 text-[12px] text-destructive">
            {t('admin.common.rangeInvalid')}
          </p>
        )}
      </Card>

      {isLoading ? (
        <MetricsSkeletons />
      ) : (
        metrics && (
          <div className="space-y-4">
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
                  metrics.averageScore != null && Number.isFinite(metrics.averageScore)
                    ? `${metrics.averageScore.toFixed(1)} / 10`
                    : NO_DATA
                }
              />
              <MetricCard
                label={t('analytics.avgDuration')}
                value={formatDuration(metrics.averageDuration, t)}
              />
            </div>
            {metrics.totalSessions === 0 && (
              <EmptyState
                title={t('admin.analytics.empty')}
                description={t('admin.analytics.emptyHint')}
              />
            )}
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
