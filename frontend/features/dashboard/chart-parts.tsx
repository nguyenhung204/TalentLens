'use client';

import type { ReactNode } from 'react';
import type { FitLevel } from '@/lib/report-model/fit';

/**
 * Chart chrome shared by the dashboard charts. Colors are CSS variables set on
 * the chart wrapper (CHART_VARS), with a dark step chosen separately, so no
 * global token is added. Band colors follow the report tones (low = poor,
 * partial = fair, good/strong = two steps of good); light and dark sets were
 * run through the dataviz palette validator (CVD-separated, legend + table
 * carry identity too).
 */
export const CHART_VARS =
  '[--dash-axis:var(--muted)] [--dash-grid:var(--border)] [--dash-bar:var(--accent)] ' +
  '[--band-low:#dc2626] [--band-partial:#e8a33d] [--band-good:#50b596] [--band-strong:#047857] ' +
  '[.dark_&]:[--band-low:#e5534b] [.dark_&]:[--band-partial:#d4952a] [.dark_&]:[--band-good:#45c79c] [.dark_&]:[--band-strong:#24936f]';

export const BAND_FILL: Record<FitLevel, string> = {
  low: 'var(--band-low)',
  partial: 'var(--band-partial)',
  good: 'var(--band-good)',
  strong: 'var(--band-strong)',
};

export const AXIS_TICK = { fill: 'var(--dash-axis)', fontSize: 11 };

/** Hover card: values in text ink, the colored swatch carries identity. */
export function TooltipBox({ title, rows }: { title: ReactNode; rows: Array<{ label: string; value: ReactNode; color?: string }> }) {
  return (
    <div className="rounded-md border border-border bg-surface px-3 py-2 text-[12px] shadow-md">
      <p className="mb-1 font-medium text-foreground">{title}</p>
      {rows.map((row) => (
        <p key={row.label} className="flex items-center justify-between gap-4 text-muted">
          <span className="flex items-center gap-1.5">
            {row.color && <span className="h-2 w-2 rounded-sm" style={{ background: row.color }} aria-hidden />}
            {row.label}
          </span>
          <span className="tabular-nums text-foreground">{row.value}</span>
        </p>
      ))}
    </div>
  );
}

/** Screen-reader table behind every chart. */
export function SrTable({ caption, head, rows }: { caption: string; head: string[]; rows: Array<Array<ReactNode>> }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((cells, i) => (
          <tr key={i}>{cells.map((cell, j) => (j === 0 ? <th key={j} scope="row">{cell}</th> : <td key={j}>{cell}</td>))}</tr>
        ))}
      </tbody>
    </table>
  );
}
