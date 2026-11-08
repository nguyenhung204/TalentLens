'use client';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { formatNumber } from '@/components/admin/charts/format';
import type { OpsStatus, ProbeState } from '@/features/admin/types';
import { useI18n } from '@/lib/i18n';

const DEPENDENCIES = ['postgres', 'redis', 'kafka', 'temporal', 'ai'] as const;

const STATE_VARIANT: Record<ProbeState, 'success' | 'destructive' | 'neutral'> = {
  up: 'success',
  down: 'destructive',
  unknown: 'neutral',
};

const STATE_LEVEL: Record<ProbeState, string> = { up: 'ok', down: 'error', unknown: 'unknown' };

/** One row per probed dependency: state, probe latency, last error. */
export function DependenciesSection({
  status,
  isLoading,
}: {
  status: OpsStatus | undefined;
  isLoading: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <Card className="space-y-3">
      <h2 className="text-[14px] font-semibold text-foreground">{t('adminConsole.infra.dependencies')}</h2>
      {isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : !status ? (
        <p className="text-[13px] text-muted">{t('adminConsole.common.unavailable')}</p>
      ) : (
        <div className="overflow-x-auto">
        <table className="w-full table-fixed text-left text-[13px]">
          <thead className="text-[11px] uppercase text-muted">
            <tr>
              <th className="w-32 py-1.5 pr-4">{t('adminConsole.infra.name')}</th>
              <th className="w-28 py-1.5 pr-4">{t('adminConsole.infra.state')}</th>
              <th className="w-24 py-1.5 pr-4 text-right">{t('adminConsole.infra.latency')}</th>
              <th className="py-1.5">{t('adminConsole.infra.error')}</th>
            </tr>
          </thead>
          <tbody>
            {DEPENDENCIES.map((name) => {
              const dep = status.dependencies[name];
              const state: ProbeState = dep?.status ?? 'unknown';
              return (
                <tr key={name} data-testid={`dep-${name}`} data-level={STATE_LEVEL[state]} className="border-t border-border/60">
                  <td className="py-1.5 pr-4 font-medium">{t(`adminConsole.dep.${name}`)}</td>
                  <td className="py-1.5 pr-4">
                    <Badge variant={STATE_VARIANT[state]}>{t(`adminConsole.state.${state}`)}</Badge>
                  </td>
                  <td className="py-1.5 pr-4 text-right tabular-nums">
                    {typeof dep?.latencyMs === 'number' ? `${formatNumber(dep.latencyMs, locale)} ms` : '-'}
                  </td>
                  <td className="py-1.5 text-[12px] text-muted">
                    <div className="truncate" title={dep?.error}>
                      {dep?.error ?? ''}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      )}
    </Card>
  );
}
