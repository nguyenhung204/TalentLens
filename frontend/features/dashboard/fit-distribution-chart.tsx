'use client';

import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useI18n } from '@/lib/i18n';
import { FIT_LEVELS } from '@/lib/report-model/fit';
import type { HrStats } from '@/features/hr-views/types';
import { AXIS_TICK, BAND_FILL, CHART_VARS, SrTable, TooltipBox, fitLabel } from './chart-parts';

const ROW_HEIGHT = 36;
export const AXIS_WIDTH = 160;

/**
 * Campaign name on the category axis: one line, cut to the axis width (by
 * estimated text width) with "…" and clipped by its own <svg> as a hard stop,
 * left-aligned in the axis area. Recharts' default tick
 * wraps by words and right-aligns, so a long name overlapped the next row and
 * a long word without spaces lost its beginning past the SVG edge.
 */
export function CampaignTick({ x = 0, y = 0, payload }: { x?: number; y?: number; payload?: { value?: unknown } }) {
  const full = String(payload?.value ?? '');
  const width = AXIS_WIDTH - 16;
  return (
    <svg x={x - AXIS_WIDTH + 8} y={y - ROW_HEIGHT / 2} width={width} height={ROW_HEIGHT} overflow="hidden">
      <text x={0} y={ROW_HEIGHT / 2} dy={4} textAnchor="start" fill={AXIS_TICK.fill} fontSize={AXIS_TICK.fontSize}>
        <title>{full}</title>
        {fitLabel(full, width, AXIS_TICK.fontSize)}
      </text>
    </svg>
  );
}

/**
 * Fit band mix per open campaign: one stacked horizontal bar per campaign,
 * bands in fixed order low → strong. Only interviewed candidates have a band.
 */
export function FitDistributionChart({ campaigns }: { campaigns: HrStats['campaigns'] }) {
  const { t } = useI18n();
  const title = t('hrViews.dash.fitTitle');
  if (campaigns.length === 0) return null;
  const data = campaigns.map((c) => ({ title: c.title, ...c.fit }));
  const bandLabel = (level: (typeof FIT_LEVELS)[number]) => t(`fit.level.${level}`);

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
        <ul className={`flex gap-4 text-[12px] text-muted ${CHART_VARS}`} aria-label={t('hrViews.dash.legend')}>
          {FIT_LEVELS.map((level) => (
            <li key={level} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: BAND_FILL[level] }} aria-hidden />
              {bandLabel(level)}
            </li>
          ))}
        </ul>
      </div>
      <div
        className={`mt-3 ${CHART_VARS}`}
        style={{ height: data.length * ROW_HEIGHT + 8 }}
        role="img"
        aria-label={title}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top: 0, right: 16, bottom: 0, left: 0 }} barCategoryGap={8}>
            <XAxis type="number" hide allowDecimals={false} />
            <YAxis
              type="category"
              dataKey="title"
              width={AXIS_WIDTH}
              tick={<CampaignTick />}
              tickFormatter={(value: string) => fitLabel(value, AXIS_WIDTH - 16)}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              cursor={{ fill: 'var(--dash-grid)', opacity: 0.4 }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                if (!row) return null;
                return (
                  <TooltipBox
                    title={row.title}
                    rows={FIT_LEVELS.map((level) => ({ label: bandLabel(level), value: row[level], color: BAND_FILL[level] }))}
                  />
                );
              }}
            />
            {FIT_LEVELS.map((level) => (
              <Bar
                key={level}
                dataKey={level}
                stackId="fit"
                fill={BAND_FILL[level]}
                stroke="var(--surface)"
                strokeWidth={2}
                maxBarSize={24}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <SrTable
        caption={title}
        head={[t('hrViews.list.campaign'), ...FIT_LEVELS.map(bandLabel)]}
        rows={data.map((row) => [row.title, ...FIT_LEVELS.map((level) => row[level])])}
      />
    </div>
  );
}
