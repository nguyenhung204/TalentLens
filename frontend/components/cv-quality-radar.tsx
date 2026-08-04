'use client';

import type { RadarScores } from '@/types/jd-match';
import { useI18n } from '@/lib/i18n';

const AXES = [
  { key: 'format', labelKey: 'cvBriefing.radar.format' },
  { key: 'skills', labelKey: 'cvBriefing.radar.skills' },
  { key: 'content', labelKey: 'cvBriefing.radar.content' },
  { key: 'sections', labelKey: 'cvBriefing.radar.sections' },
  { key: 'style', labelKey: 'cvBriefing.radar.style' },
] as const;

type AxisKey = (typeof AXES)[number]['key'];

const LEVELS = 5;
const SIZE = 300;
const CX = SIZE / 2;
const CY = SIZE / 2;
const MAX_R = 100;

function clampScore(n: number | undefined | null): number {
  if (typeof n !== 'number' || Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function polar(angleRad: number, radius: number): { x: number; y: number } {
  return {
    x: CX + radius * Math.cos(angleRad),
    y: CY + radius * Math.sin(angleRad),
  };
}

function axisAngle(index: number, total: number): number {
  return -Math.PI / 2 + (index * 2 * Math.PI) / total;
}

function polygonPoints(values: number[]): string {
  return values
    .map((v, i) => {
      const p = polar(axisAngle(i, values.length), (v / 100) * MAX_R);
      return `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
    })
    .join(' ');
}

/** CV quality spider chart — diagram only, product surface styling. */
export function CvQualityRadar({ scores }: { scores: RadarScores }) {
  const { t } = useI18n();
  const values = AXES.map((a) => clampScore(scores[a.key as AxisKey]));
  const dataPoints = polygonPoints(values);

  return (
    <section
      className="rounded-xl border border-border bg-surface p-5"
      aria-label={t('cvBriefing.radar.title')}
    >
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
        {t('cvBriefing.radar.title')}
      </h2>

      <div className="mt-4 flex justify-center">
        <svg
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="h-[220px] w-[220px] sm:h-[260px] sm:w-[260px]"
          role="img"
        >
          <title>{t('cvBriefing.radar.title')}</title>
          {Array.from({ length: LEVELS }, (_, level) => {
            const r = ((level + 1) / LEVELS) * MAX_R;
            const pts = Array.from({ length: AXES.length }, (__, i) => {
              const p = polar(axisAngle(i, AXES.length), r);
              return `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
            }).join(' ');
            return (
              <polygon
                key={level}
                points={pts}
                fill="none"
                className="stroke-border"
                strokeWidth={level === LEVELS - 1 ? 1.25 : 1}
              />
            );
          })}
          {AXES.map((_, i) => {
            const tip = polar(axisAngle(i, AXES.length), MAX_R);
            return (
              <line
                key={`spoke-${i}`}
                x1={CX}
                y1={CY}
                x2={tip.x}
                y2={tip.y}
                className="stroke-border"
                strokeWidth={1}
              />
            );
          })}
          <polygon
            points={dataPoints}
            className="fill-accent/40 stroke-accent"
            strokeWidth={2}
            strokeLinejoin="round"
          />
          {values.map((v, i) => {
            const p = polar(axisAngle(i, AXES.length), (v / 100) * MAX_R);
            return (
              <circle
                key={`dot-${i}`}
                cx={p.x}
                cy={p.y}
                r={4}
                className="fill-surface stroke-accent"
                strokeWidth={2}
              />
            );
          })}
          {AXES.map((axis, i) => {
            const p = polar(axisAngle(i, AXES.length), MAX_R + 26);
            return (
              <text
                key={axis.key}
                x={p.x}
                y={p.y}
                textAnchor="middle"
                dominantBaseline="middle"
                className="fill-muted text-[11px] font-medium uppercase tracking-wide"
              >
                {t(axis.labelKey)}
              </text>
            );
          })}
        </svg>
      </div>
    </section>
  );
}
