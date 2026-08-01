'use client';

/**
 * Presentational building blocks for the HR candidate report.
 *
 * The report reads as a document: hairline rules instead of stacked cards,
 * uppercase mono eyebrows over every block, tabular figures, and one accent.
 * Colours come from the app's semantic tokens so dark mode keeps working.
 */

import type { ReactNode } from 'react';
import { Circle, Warning } from '@phosphor-icons/react';
import type { ReportTone } from '@/types/report';

export const TONE_TEXT: Record<ReportTone, string> = {
  poor: 'text-destructive',
  fair: 'text-warning',
  good: 'text-success',
  neutral: 'text-foreground',
};

export const TONE_BAR: Record<ReportTone, string> = {
  poor: 'bg-destructive',
  fair: 'bg-warning',
  good: 'bg-success',
  neutral: 'bg-foreground/70',
};

export const TONE_DOT: Record<ReportTone, string> = {
  poor: 'bg-destructive',
  fair: 'bg-warning',
  good: 'bg-success',
  neutral: 'bg-muted',
};

export const TONE_BADGE: Record<ReportTone, string> = {
  poor: 'border-destructive/20 bg-destructive/10 text-destructive',
  fair: 'border-warning/20 bg-warning/10 text-warning',
  good: 'border-success/20 bg-success/10 text-success',
  neutral: 'border-border bg-muted/10 text-muted',
};

/** Small uppercase mono label that opens every block in the report. */
export function Eyebrow({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p
      className={`font-report-mono text-[11px] font-medium uppercase tracking-[0.14em] text-muted ${className}`}
    >
      {children}
    </p>
  );
}

/** Serif section heading — the document voice of the report. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="font-report-serif text-[15px] font-semibold text-foreground">
      {children}
    </h2>
  );
}

export function ReportCard({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-md border border-border bg-surface p-4 ${className}`}>
      {children}
    </div>
  );
}

export function ScoreBar({
  value,
  max = 10,
  tone = 'neutral',
}: {
  value: number;
  max?: number;
  tone?: ReportTone;
}) {
  const pct = Math.max(2, Math.min(100, (value / max) * 100));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/8">
      <div
        className={`h-full rounded-full ${TONE_BAR[tone]}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/**
 * Horizontal score chart. Rendered with layout primitives rather than a chart
 * library: it is a labelled bar list, and this keeps the report dependency-free
 * and printable.
 */
export function ScoreBarChart({
  data,
  max = 10,
  unit = '',
  emptyLabel,
}: {
  data: { key: string; label: string; score: number; tone: ReportTone }[];
  max?: number;
  /** Appended to each figure, e.g. `%`. Empty for the 0–10 score scale. */
  unit?: string;
  emptyLabel: string;
}) {
  if (data.length === 0) {
    return <p className="text-sm text-muted">{emptyLabel}</p>;
  }
  return (
    <ul className="space-y-2.5">
      {data.map((datum) => (
        <li
          key={datum.key}
          className="grid grid-cols-[minmax(5rem,9rem)_1fr_auto] items-center gap-3"
        >
          <span className="truncate text-[12.5px] text-foreground" title={datum.label}>
            {datum.label}
          </span>
          <ScoreBar value={datum.score} max={max} tone={datum.tone} />
          <span
            className={`font-report-mono w-12 text-right text-xs tabular-nums ${TONE_TEXT[datum.tone]}`}
          >
            {unit ? `${Math.round(datum.score)}${unit}` : datum.score.toFixed(1)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One cell of the proctoring metric strip. */
export function StatCell({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="bg-surface px-3 py-3 text-center">
      <p className="font-report-mono text-lg font-medium tabular-nums text-foreground">
        {value}
      </p>
      <p className="mt-1 text-[10px] uppercase tracking-wide text-muted">{label}</p>
    </div>
  );
}

/** Label / value row used by the telemetry and metadata panels. */
export function MetricRow({
  label,
  value,
  tone,
  asDefinition = false,
}: {
  label: string;
  value: ReactNode;
  tone?: ReportTone;
  /** Emit dt/dd so the row keeps its meaning inside a <dl> metadata list. */
  asDefinition?: boolean;
}) {
  const LabelTag = asDefinition ? 'dt' : 'span';
  const ValueTag = asDefinition ? 'dd' : 'span';
  return (
    <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
      <LabelTag className="text-muted">{label}</LabelTag>
      <ValueTag
        className={`font-report-mono tabular-nums ${tone ? TONE_TEXT[tone] : 'text-foreground'}`}
      >
        {value}
      </ValueTag>
    </div>
  );
}

export function FitBadge({ label, tone }: { label: string; tone: ReportTone }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <span className={`h-1.5 w-1.5 rounded-full ${TONE_DOT[tone]}`} aria-hidden />
      <span className={TONE_TEXT[tone]}>{label}</span>
    </span>
  );
}

export function Pill({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: ReportTone;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${TONE_BADGE[tone]}`}
    >
      {children}
    </span>
  );
}

/**
 * Advisory callout. Always icon + text so the meaning does not rely on colour.
 */
export function Notice({
  children,
  tone = 'fair',
}: {
  children: ReactNode;
  tone?: ReportTone;
}) {
  const border =
    tone === 'poor'
      ? 'border-l-destructive bg-destructive/8'
      : tone === 'good'
        ? 'border-l-success bg-success/8'
        : 'border-l-warning bg-warning/8';
  return (
    <div
      className={`flex items-start gap-2.5 rounded-md border-l-2 px-3.5 py-2.5 ${border}`}
    >
      <Warning
        className={`mt-0.5 shrink-0 ${tone === 'poor' ? 'text-destructive' : 'text-warning'}`}
        size={15}
        aria-hidden
      />
      <div className="text-[13px] text-foreground">{children}</div>
    </div>
  );
}

/** Terminal-style row for the technical media event log. */
export function LogRow({
  timestamp,
  tag,
  tone = 'good',
  children,
}: {
  timestamp: string;
  tag: string;
  tone?: ReportTone;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5 text-[12.5px]">
      <Circle
        className={`mt-1.5 shrink-0 ${TONE_TEXT[tone]}`}
        size={8}
        weight="fill"
        aria-hidden
      />
      <p className="font-report-mono text-foreground/80">
        <span className="text-muted">
          {timestamp} {tag}
        </span>{' '}
        {children}
      </p>
    </li>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted">{children}</p>;
}

/** Bulleted evidence list used by strengths / gaps / recommendations blocks. */
export function BulletList({
  items,
  tone = 'neutral',
}: {
  items: string[];
  tone?: ReportTone;
}) {
  return (
    <ul className="space-y-1.5">
      {items.map((item, index) => (
        <li key={`${index}-${item.slice(0, 24)}`} className="flex gap-2">
          <span
            className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT[tone]}`}
            aria-hidden
          />
          <span className="text-[13px] leading-snug text-foreground">{item}</span>
        </li>
      ))}
    </ul>
  );
}
