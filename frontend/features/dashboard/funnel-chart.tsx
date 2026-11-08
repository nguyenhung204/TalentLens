'use client';

import { useRouter } from 'next/navigation';
import { Bar, BarChart, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/lib/i18n';
import { safePercent } from '@/lib/hr-list-params';
import type { HrStats } from '@/features/hr-views/types';
import { AXIS_TICK, CHART_VARS, SrTable, TooltipBox } from './chart-parts';

export const FUNNEL_STAGES = ['candidates', 'invited', 'started', 'interviewed', 'reported'] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export interface FunnelStep {
  stage: FunnelStage;
  value: number;
  /** Conversion from the previous step, 0 when that step is 0; null on the first step. */
  percent: number | null;
}

export function funnelSteps(funnel: HrStats['funnel']): FunnelStep[] {
  return FUNNEL_STAGES.map((stage, i) => ({
    stage,
    value: funnel[stage],
    percent: i === 0 ? null : safePercent(funnel[stage], funnel[FUNNEL_STAGES[i - 1]]),
  }));
}

/** Candidate list behind one funnel step (same filter as the count, invariant I3). */
export function funnelHref(stage: FunnelStage, campaignId: string): string {
  const query = new URLSearchParams();
  if (campaignId) query.set('campaign', campaignId);
  if (stage !== 'candidates') query.set('stage', stage);
  const qs = query.toString();
  return qs ? `/candidates?${qs}` : '/candidates';
}

export function FunnelChart({ funnel, campaignId }: { funnel: HrStats['funnel']; campaignId: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const steps = funnelSteps(funnel);
  const data = steps.map((s) => ({
    ...s,
    label: t(`hrViews.dash.stage.${s.stage}`),
    text: s.percent === null ? String(s.value) : `${s.value} · ${s.percent}%`,
  }));
  const title = t('hrViews.dash.funnel');

  return (
    <Card>
      <h2 className="text-[15px] font-semibold text-foreground">{title}</h2>
      <p className="mt-1 text-[12px] text-muted">{t('hrViews.dash.funnelHint')}</p>
      <div className={`mt-4 h-56 ${CHART_VARS}`} role="img" aria-label={title}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top: 0, right: 72, bottom: 0, left: 0 }} barCategoryGap={8}>
            <XAxis type="number" hide domain={[0, 'dataMax']} />
            <YAxis type="category" dataKey="label" width={104} tick={AXIS_TICK} axisLine={false} tickLine={false} />
            <Tooltip
              cursor={{ fill: 'var(--dash-grid)', opacity: 0.4 }}
              content={({ active, payload }) => {
                const step = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                if (!step) return null;
                return (
                  <TooltipBox
                    title={step.label}
                    rows={[
                      { label: t('hrViews.dash.people'), value: step.value },
                      ...(step.percent === null ? [] : [{ label: t('hrViews.dash.fromPrevious'), value: `${step.percent}%` }]),
                    ]}
                  />
                );
              }}
            />
            <Bar
              dataKey="value"
              fill="var(--dash-bar)"
              maxBarSize={24}
              radius={[0, 4, 4, 0]}
              cursor="pointer"
              isAnimationActive={false}
              onClick={(entry: { stage?: FunnelStage }) => entry.stage && router.push(funnelHref(entry.stage, campaignId))}
            >
              <LabelList dataKey="text" position="right" fill="var(--foreground)" fontSize={12} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <SrTable
        caption={title}
        head={[t('hrViews.dash.step'), t('hrViews.dash.people'), t('hrViews.dash.fromPrevious')]}
        rows={data.map((s) => [s.label, s.value, s.percent === null ? '—' : `${s.percent}%`])}
      />
    </Card>
  );
}
