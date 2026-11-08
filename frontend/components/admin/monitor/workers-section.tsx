'use client';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner, formatDateTime } from '@/components/admin/admin-ui';
import { useWorkers } from '@/hooks/admin/use-workers';
import { useI18n } from '@/lib/i18n';

const STATE_VARIANT = { up: 'success', down: 'destructive', unknown: 'neutral' } as const;

/** Background workers (heartbeat age from PostgreSQL; stale after 60 s) and probed services. */
export function WorkersSection() {
  const { t, locale } = useI18n();
  const { data, isLoading, isError, refetch } = useWorkers();
  return (
    <Card className="space-y-3">
      <h2 className="text-[14px] font-semibold text-foreground">{t('adminConsole.infra.workers')}</h2>
      {isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : isError || !data ? (
        <ErrorBanner message={t('adminConsole.infra.workersError')} onRetry={() => void refetch()} />
      ) : data.items.length === 0 ? (
        <p className="text-[13px] text-muted">{t('adminConsole.infra.noWorkers')}</p>
      ) : (
        <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="text-[11px] uppercase text-muted">
            <tr>
              <th className="py-1.5 pr-4">{t('adminConsole.infra.name')}</th>
              <th className="py-1.5 pr-4">{t('adminConsole.infra.kind')}</th>
              <th className="py-1.5 pr-4">{t('adminConsole.infra.state')}</th>
              <th className="py-1.5 pr-4">{t('adminConsole.infra.lastSeen')}</th>
              <th className="py-1.5">{t('adminConsole.infra.host')}</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((w) => (
              <tr key={`${w.kind}:${w.name}`} className="border-t border-border/60">
                <td className="py-1.5 pr-4 font-mono text-[12px]">
                  <div className="max-w-[14rem] truncate" title={w.name}>
                    {w.name}
                  </div>
                </td>
                <td className="py-1.5 pr-4 text-muted">{t(`adminConsole.workerKind.${w.kind}`)}</td>
                <td className="py-1.5 pr-4">
                  <Badge variant={STATE_VARIANT[w.status]}>{t(`adminConsole.state.${w.status}`)}</Badge>
                </td>
                <td className="whitespace-nowrap py-1.5 pr-4 text-muted">
                  {w.lastSeenAt
                    ? `${formatDateTime(w.lastSeenAt, locale)} · ${t('adminConsole.infra.ageSeconds', { seconds: w.ageSeconds ?? 0 })}`
                    : '-'}
                </td>
                <td className="py-1.5 font-mono text-[12px] text-muted">
                  <div className="max-w-[12rem] truncate" title={w.host ?? undefined}>
                    {w.host ?? '-'}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </Card>
  );
}
