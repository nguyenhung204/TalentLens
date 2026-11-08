'use client';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/lib/i18n';

export type ChartState = 'loading' | 'error' | 'empty' | 'collecting' | 'noSignal' | 'ready';

/**
 * Card around one chart: title, its own loading / error / empty / collecting
 * state and retry. Empty and collecting keep the chart (axes) visible under
 * an overlay; only loading and error replace it, so one failing chart never
 * blanks the page.
 */
export function ChartFrame({
  title,
  subtitle,
  state,
  onRetry,
  actions,
  height = 220,
  children,
}: {
  title: string;
  subtitle?: string;
  state: ChartState;
  onRetry?: () => void;
  actions?: React.ReactNode;
  height?: number;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const overlay =
    state === 'empty'
      ? t('adminConsole.chart.empty')
      : state === 'collecting'
        ? t('adminConsole.chart.collecting')
        : state === 'noSignal'
          ? t('adminConsole.chart.noLiveData')
          : null;

  return (
    <Card className="space-y-3" data-chart-state={state}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold text-foreground">{title}</h3>
          {subtitle && <p className="text-[12px] text-muted">{subtitle}</p>}
        </div>
        {actions}
      </div>
      <div className="relative" style={{ height }}>
        {state === 'loading' ? (
          <Skeleton className="h-full w-full" />
        ) : state === 'error' ? (
          <div
            role="alert"
            className="flex h-full flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border text-[13px] text-muted"
          >
            <span>{t('adminConsole.chart.loadError')}</span>
            {onRetry && (
              <Button size="xs" variant="secondary" onClick={onRetry}>
                {t('adminConsole.chart.retry')}
              </Button>
            )}
          </div>
        ) : (
          <>
            {children}
            {overlay && (
              <div
                role="status"
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
              >
                <span className="rounded-md bg-surface/90 px-3 py-1.5 text-[13px] text-muted">
                  {overlay}
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
