import { Container } from './container';

export interface Stat {
  figure: string;
  label: string;
  /** Optional short qualifier rendered in small type after the figure */
  qualifier?: string;
}

/**
 * StatsBar — a sparse horizontal metrics strip.
 *
 * Design intent:
 * - Three or four editorial figures: large tabular-mono numerals with a
 *   short descriptive label beneath. The figures are the design —
 *   no icons, no backgrounds, no charts.
 * - Separated by 1 px vertical hairlines (the CSS `divide-x` pattern)
 *   rather than spacing alone — a nod to the Swiss grid's visible
 *   structure principle.
 * - The qualifier (e.g. "avg." "per campaign") is set small and muted,
 *   so the primary figure reads at a glance.
 * - Sits in a warm editorial surface band for tonal variety between sections.
 */
export function StatsBar({ stats }: { stats: Stat[] }) {
  return (
    <div className="border-y border-border bg-surface-editorial">
      <Container>
        <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
          {stats.map((stat) => (
            <div
              key={stat.label}
              className="flex flex-col gap-1.5 px-0 py-10 sm:px-8 first:sm:pl-0 last:sm:pr-0"
            >
              {/* Primary figure */}
              <div className="flex items-baseline gap-1.5">
                <span className="text-figure text-[2.5rem] font-semibold leading-none tracking-tight text-foreground">
                  {stat.figure}
                </span>
                {stat.qualifier && (
                  <span className="text-[11px] text-muted">{stat.qualifier}</span>
                )}
              </div>
              {/* Label */}
              <p className="text-[13px] leading-snug text-muted">{stat.label}</p>
            </div>
          ))}
        </div>
      </Container>
    </div>
  );
}
