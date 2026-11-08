'use client';

import { TREND_RANGES, type TrendRange } from '@/features/admin/trend-types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/cn';

/** Segmented 24h / 7d / 30d / 90d control (one per page, above the charts). */
export function RangeSelect({
  value,
  onChange,
}: {
  value: TrendRange;
  onChange: (next: TrendRange) => void;
}) {
  const { t } = useI18n();
  return (
    <div role="group" aria-label={t('adminConsole.chart.range')} className="inline-flex rounded-md border border-border p-0.5">
      {TREND_RANGES.map((range) => (
        <button
          key={range}
          type="button"
          aria-pressed={value === range}
          onClick={() => onChange(range)}
          className={cn(
            'rounded px-2.5 py-1 text-[12px] transition-colors',
            value === range
              ? 'bg-accent/10 font-medium text-foreground'
              : 'text-muted hover:bg-surface-raised hover:text-foreground',
          )}
        >
          {t(`adminConsole.range.${range}`)}
        </button>
      ))}
    </div>
  );
}
