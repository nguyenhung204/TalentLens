'use client';

import { Suspense } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { RangeSelect } from '@/components/admin/charts/range-select';
import { IncidentsSection } from '@/components/admin/monitor/incidents-section';
import { MonitorHeader } from '@/components/admin/monitor/monitor-header';
import { OverviewHealthSection } from '@/components/admin/monitor/overview-health-section';
import { OverviewTrendsSection } from '@/components/admin/monitor/overview-trends-section';
import { useOpsStatus } from '@/hooks/admin/use-ops-status';
import { useRangeParam } from '@/hooks/admin/use-range-param';
import { useI18n } from '@/lib/i18n';

/** Monitoring overview: health, current incidents, headline trends. */
export default function AdminMonitorOverviewPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <Overview />
    </Suspense>
  );
}

function Overview() {
  const { t } = useI18n();
  const { data, isLoading } = useOpsStatus();
  const [range, setRange] = useRangeParam();
  return (
    <div className="space-y-5">
      <MonitorHeader title={t('adminConsole.overview.title')} subtitle={t('adminConsole.overview.subtitle')} />
      <OverviewHealthSection status={data} isLoading={isLoading} />
      <IncidentsSection status={data} isLoading={isLoading} />
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-foreground">{t('adminConsole.overview.trends')}</h2>
        <RangeSelect value={range} onChange={setRange} />
      </div>
      <OverviewTrendsSection range={range} />
    </div>
  );
}
