'use client';

import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { LiveChart } from '@/components/admin/charts/live-chart';
import { formatNumber, seriesColor } from '@/components/admin/charts/format';
import type { OpsStatus } from '@/features/admin/types';
import { useOpsLiveSamples } from '@/hooks/admin/use-ops-live-buffer';
import { useI18n } from '@/lib/i18n';

/** Kafka consumer-group lag: table of the current snapshot + live total-lag chart. */
export function KafkaSection({
  status,
  isLoading,
}: {
  status: OpsStatus | undefined;
  isLoading: boolean;
}) {
  const { t, locale } = useI18n();
  const samples = useOpsLiveSamples();
  const kafka = status?.kafka;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Card className="space-y-3">
        <h2 className="text-[14px] font-semibold">{t('admin.system.kafkaGroups')}</h2>
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : !kafka || !kafka.available ? (
          <p className="text-[13px] text-muted">{t('adminConsole.pipeline.kafkaUnavailable')}</p>
        ) : kafka.groups.length === 0 ? (
          <p className="text-[13px] text-muted">{t('adminConsole.pipeline.noGroups')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="text-[11px] uppercase text-muted">
                <tr>
                  <th className="py-1.5 pr-4">{t('admin.system.group')}</th>
                  <th className="py-1.5 pr-4 text-right">{t('admin.system.lag')}</th>
                  <th className="py-1.5">{t('admin.system.topTopic')}</th>
                </tr>
              </thead>
              <tbody>
                {kafka.groups.map((g) => (
                  <tr key={g.groupId} className="border-t border-border/60">
                    <td className="py-1.5 pr-4 font-mono text-[12px]">{g.groupId}</td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">{formatNumber(g.totalLag, locale)}</td>
                    <td className="py-1.5 font-mono text-[12px] text-muted">{g.topics[0]?.topic ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <LiveChart
        title={t('adminConsole.live.kafkaLag')}
        samples={samples}
        series={[
          { key: 'kafkaLagTotal', labelKey: 'adminConsole.series.lag', color: seriesColor(0), value: (s) => s.kafkaLagTotal },
        ]}
      />
    </div>
  );
}
