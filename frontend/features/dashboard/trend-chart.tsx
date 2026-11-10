'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/lib/i18n';
import type { HrStats } from '@/features/hr-views/types';
import { AXIS_TICK, CHART_VARS, SrTable, TooltipBox } from './chart-parts';

/** 'YYYY-MM-DD' (already a local day from the server) → 'dd/MM', no timezone math. */
export function shortDay(date: string): string {
  const [, month, day] = date.split('-');
  return day && month ? `${day}/${month}` : date;
}

/** Completed interviews per local day, last 14 days (server zero-fills). */
export function TrendChart({ trend }: { trend: HrStats['trend'] }) {
  const { t } = useI18n();
  const total = trend.reduce((sum, d) => sum + d.completed, 0);
  const data = trend.map((d) => ({ ...d, day: shortDay(d.date) }));
  const title = t('hrViews.dash.trend');

  return (
    <Card>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-foreground">{title}</h2>
        <p className="text-[12px] text-muted">{t('hrViews.dash.trendTotal', { count: total })}</p>
      </div>
      <div className={`mt-4 h-56 ${CHART_VARS}`} role="img" aria-label={title}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -16 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke="var(--dash-grid)" />
            <XAxis dataKey="day" tick={AXIS_TICK} axisLine={false} tickLine={false} interval={1} />
            <YAxis allowDecimals={false} tick={AXIS_TICK} axisLine={false} tickLine={false} width={40} />
            <Tooltip
              cursor={{ fill: 'var(--dash-grid)', opacity: 0.4 }}
              content={({ active, payload }) => {
                const day = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                if (!day) return null;
                return <TooltipBox title={day.day} rows={[{ label: t('hrViews.dash.completed'), value: day.completed }]} />;
              }}
            />
            <Bar dataKey="completed" fill="var(--dash-bar)" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <SrTable
        caption={title}
        head={[t('hrViews.dash.day'), t('hrViews.dash.completed')]}
        rows={data.map((d) => [d.day, d.completed])}
      />
    </Card>
  );
}
