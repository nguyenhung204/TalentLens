'use client';

import { Suspense } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { RangeSelect } from '@/components/admin/charts/range-select';
import { TrendCard } from '@/components/admin/charts/trend-card';
import { seriesColor } from '@/components/admin/charts/format';
import { KafkaSection } from '@/components/admin/monitor/kafka-section';
import { MonitorHeader } from '@/components/admin/monitor/monitor-header';
import { PipelineQueuesSection } from '@/components/admin/monitor/pipeline-queues-section';
import { useOpsStatus } from '@/hooks/admin/use-ops-status';
import { useRangeParam } from '@/hooks/admin/use-range-param';
import { useI18n } from '@/lib/i18n';

/** Pipeline & queues: Kafka lag, outbox, rich media, evaluation; DLQ + outbox trends. */
export default function AdminMonitorPipelinePage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <Pipeline />
    </Suspense>
  );
}

function Pipeline() {
  const { t } = useI18n();
  const { data, isLoading } = useOpsStatus();
  const [range, setRange] = useRangeParam();
  return (
    <div className="space-y-5">
      <MonitorHeader title={t('adminConsole.pipeline.title')} subtitle={t('adminConsole.pipeline.subtitle')} />
      <PipelineQueuesSection status={data} isLoading={isLoading} />
      <KafkaSection status={data} isLoading={isLoading} />
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-foreground">{t('adminConsole.overview.trends')}</h2>
        <RangeSelect value={range} onChange={setRange} />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TrendCard
          metric="dead-letters"
          range={range}
          title={t('adminConsole.trend.deadLetters')}
          series={[
            { key: 'opened', labelKey: 'adminConsole.series.opened', color: seriesColor(0), kind: 'bar' },
            { key: 'resolved', labelKey: 'adminConsole.series.resolved', color: seriesColor(1), kind: 'bar' },
          ]}
        />
        <TrendCard
          metric="outbox"
          range={range}
          title={t('adminConsole.trend.outbox')}
          series={[
            { key: 'created', labelKey: 'adminConsole.series.created', color: seriesColor(0), kind: 'line' },
            { key: 'failed', labelKey: 'adminConsole.series.failed', color: seriesColor(1), kind: 'line' },
          ]}
        />
      </div>
    </div>
  );
}
