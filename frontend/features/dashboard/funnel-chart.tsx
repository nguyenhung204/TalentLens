'use client';

import { useRouter } from 'next/navigation';
import type { KeyboardEvent } from 'react';
import { Bar, BarChart, LabelList, Rectangle, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/lib/i18n';
import { safePercent } from '@/lib/hr-list-params';
import type { HrStats } from '@/features/hr-views/types';
import { AXIS_TICK, CHART_VARS, compactNumber, SrTable, TooltipBox } from './chart-parts';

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

interface FunnelBarProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  payload?: { stage: FunnelStage; label: string; text: string };
  onOpen: (stage: FunnelStage) => void;
  ariaLabel: (label: string, text: string) => string;
}

/** One bar, reachable with Tab and opened with Enter/Space like the click. */
export function FunnelBar({ x = 0, y = 0, width = 0, height = 0, payload, onOpen, ariaLabel }: FunnelBarProps) {
  if (!payload) return null;
  const open = () => onOpen(payload.stage);
  const onKeyDown = (event: KeyboardEvent<SVGGElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  };
  return (
    <g
      role="link"
      tabIndex={0}
      aria-label={ariaLabel(payload.label, payload.text)}
      onClick={open}
      onKeyDown={onKeyDown}
      className="cursor-pointer outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
    >
      {/* Keeps the group's box (and the focus ring) at least 24 px wide when the value is 0. */}
      <rect x={x} y={y} width={Math.max(width, 24)} height={height} fill="transparent" />
      <Rectangle x={x} y={y} width={width} height={height} radius={[0, 4, 4, 0]} fill="var(--dash-bar)" />
    </g>
  );
}

export function FunnelChart({ funnel, campaignId }: { funnel: HrStats['funnel']; campaignId: string }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const steps = funnelSteps(funnel);
  const data = steps.map((s) => ({
    ...s,
    label: t(`hrViews.dash.stage.${s.stage}`),
    text: s.percent === null ? compactNumber(s.value, locale) : `${compactNumber(s.value, locale)} · ${s.percent}%`,
  }));
  const title = t('hrViews.dash.funnel');

  return (
    <Card>
      <h2 className="text-[15px] font-semibold text-foreground">{title}</h2>
      <p className="mt-1 text-[12px] text-muted">{t('hrViews.dash.funnelHint')}</p>
      {/* A group, not an img: the bars inside are links (an img hides its children). */}
      <div className={`mt-4 h-56 ${CHART_VARS}`} role="group" aria-label={title}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top: 0, right: 96, bottom: 0, left: 0 }} barCategoryGap={8}>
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
              isAnimationActive={false}
              shape={(props: Omit<FunnelBarProps, 'onOpen' | 'ariaLabel'>) => (
                <FunnelBar
                  {...props}
                  onOpen={(stage) => router.push(funnelHref(stage, campaignId))}
                  ariaLabel={(label, text) => t('hrViews.dash.openStep', { step: `${label} (${text})` })}
                />
              )}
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
