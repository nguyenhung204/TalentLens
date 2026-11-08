'use client';

import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { LiveChart } from '@/components/admin/charts/live-chart';
import { formatNumber, formatRatio, seriesColor } from '@/components/admin/charts/format';
import type { OpsStatus } from '@/features/admin/types';
import { useOpsLiveSamples } from '@/hooks/admin/use-ops-live-buffer';
import { LIVE_LATENCY_KEYS } from '@/stores/ops-live-store';
import { useI18n } from '@/lib/i18n';

/** Live-session capacity (ratio "-" when no limit is configured) + live charts. */
export function CapacitySection({
  status,
  isLoading,
}: {
  status: OpsStatus | undefined;
  isLoading: boolean;
}) {
  const { t, locale } = useI18n();
  const samples = useOpsLiveSamples();
  const live = status?.liveSessions;
  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center gap-6">
        <h2 className="text-[14px] font-semibold text-foreground">{t('adminConsole.infra.capacity')}</h2>
        {isLoading ? (
          <Skeleton className="h-6 w-48" />
        ) : !live ? (
          <span className="text-[13px] text-muted">{t('adminConsole.common.unavailable')}</span>
        ) : (
          <dl className="flex flex-wrap gap-6 text-[13px]">
            <div>
              <dt className="text-muted">{t('adminConsole.infra.liveActive')}</dt>
              <dd className="text-[20px] font-semibold tabular-nums">{formatNumber(live.active, locale)}</dd>
            </div>
            <div>
              <dt className="text-muted">{t('adminConsole.infra.liveCapacity')}</dt>
              <dd className="text-[20px] font-semibold tabular-nums">
                {live.capacity > 0 ? formatNumber(live.capacity, locale) : t('adminConsole.infra.unlimited')}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t('adminConsole.infra.liveUsage')}</dt>
              <dd className="text-[20px] font-semibold tabular-nums">{formatRatio(live.active, live.capacity)}</dd>
            </div>
          </dl>
        )}
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <LiveChart
          title={t('adminConsole.live.sessions')}
          samples={samples}
          series={[
            { key: 'liveActive', labelKey: 'adminConsole.infra.liveActive', color: seriesColor(0), value: (s) => s.liveActive },
          ]}
        />
        <LiveChart
          title={t('adminConsole.live.latency')}
          samples={samples}
          // Four series max (fixed palette); temporal latency stays in the table.
          series={LIVE_LATENCY_KEYS.filter((k) => k !== 'temporal').map((key, i) => ({
            key,
            labelKey: `adminConsole.dep.${key}`,
            color: seriesColor(i),
            value: (s) => s.latency[key],
          }))}
        />
      </div>
    </div>
  );
}
