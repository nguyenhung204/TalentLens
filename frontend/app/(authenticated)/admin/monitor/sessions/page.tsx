'use client';

import { Suspense, useState } from 'react';
import { Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader, enumLabel } from '@/components/admin/admin-ui';
import { RangeSelect } from '@/components/admin/charts/range-select';
import { TrendCard } from '@/components/admin/charts/trend-card';
import { seriesColor } from '@/components/admin/charts/format';
import { ProblemSessionsSection } from '@/components/admin/monitor/problem-sessions-section';
import { PROBLEM_SESSION_STATUSES } from '@/features/admin/types';
import { useRangeParam } from '@/hooks/admin/use-range-param';
import { useI18n } from '@/lib/i18n';

const DEFAULT_PAGE_SIZE = 20;

/** Interview sessions: server-paged problem sessions + sessions-per-day trend. */
export default function AdminMonitorSessionsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <Sessions />
    </Suspense>
  );
}

function Sessions() {
  const { t } = useI18n();
  const [range, setRange] = useRangeParam();
  const [status, setStatus] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  return (
    <div className="space-y-5">
      <PageHeader title={t('admin.sessions.title')} subtitle={t('admin.sessions.subtitle')} />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="sessions-status" className="text-[12px] font-medium text-muted">
          {t('admin.sessions.filterStatus')}
        </label>
        <Select
          id="sessions-status"
          value={status}
          className="w-auto min-w-48"
          onChange={(e) => {
            setStatus(e.target.value);
            setPageIndex(0);
          }}
        >
          <option value="">{t('admin.sessions.allStatuses')}</option>
          {PROBLEM_SESSION_STATUSES.map((value) => (
            <option key={value} value={value}>
              {enumLabel(t, 'admin.sessions.statusValue', value)}
            </option>
          ))}
        </Select>
      </div>
      <ProblemSessionsSection
        status={status}
        pageIndex={pageIndex}
        pageSize={pageSize}
        onPageChange={setPageIndex}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPageIndex(0);
        }}
      />
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-foreground">{t('adminConsole.overview.trends')}</h2>
        <RangeSelect value={range} onChange={setRange} />
      </div>
      <TrendCard
        metric="sessions"
        range={range}
        title={t('adminConsole.trend.sessions')}
        series={[
          { key: 'created', labelKey: 'adminConsole.series.created', color: seriesColor(0), kind: 'bar' },
          { key: 'completed', labelKey: 'adminConsole.series.completed', color: seriesColor(1), kind: 'bar' },
          { key: 'failed', labelKey: 'adminConsole.series.failed', color: seriesColor(2), kind: 'line' },
        ]}
      />
    </div>
  );
}
