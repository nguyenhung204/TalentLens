import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { Button } from '@/components/ui/button';
import { Container, SectionLabel } from './container';

export interface HeroProps {
  eyebrow?: string;
  headline: ReactNode;
  subtext: ReactNode;
  primaryCta: { label: string; href: string };
  secondaryCta?: { label: string; href: string };
  visual?: ReactNode;
}

/**
 * Editorial hero — the opening statement of the TalentLens landing page.
 *
 * Design intent:
 * - Asymmetric two-column grid (55/45): text takes the primary left column,
 *   the visual the right. Not centered — editorial publications never center
 *   their lead article; they use column tension.
 * - Headline uses Source Serif 4 italic via `.text-display` — the editorial
 *   serif voice is reserved exclusively for the hero and major section
 *   marquees. Product UI stays on Inter.
 * - Generous top/bottom padding: the hero needs room to breathe. Visitors
 *   should arrive and feel space before they read.
 * - CTA pair: primary (solid accent) + text link with arrow. No secondary
 *   outline button — the text link is lighter and more editorial.
 * - The right column visual is deliberately abstract: layered panels
 *   suggesting a dashboard without fabricating a screenshot. Replaced
 *   by a real screenshot when available.
 */
export function Hero({ eyebrow, headline, subtext, primaryCta, secondaryCta, visual }: HeroProps) {
  return (
    <div className="relative overflow-hidden bg-surface-editorial pt-20 pb-24 sm:pt-24 sm:pb-28 lg:pt-28 lg:pb-32">

      {/* Subtle editorial texture overlay — very light warm grain effect via CSS */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.025]"
        style={{
          backgroundImage:
            'repeating-linear-gradient(0deg, transparent, transparent 47px, var(--border) 47px, var(--border) 48px), repeating-linear-gradient(90deg, transparent, transparent 47px, var(--border) 47px, var(--border) 48px)',
        }}
      />

      <Container className="relative">
        <div className="grid grid-cols-1 items-center gap-16 lg:grid-cols-[1.1fr_0.9fr] lg:gap-20">

          {/* Left: editorial text column */}
          <div>
            {eyebrow && (
              <SectionLabel className="mb-5 text-accent">{eyebrow}</SectionLabel>
            )}

            {/* Display headline: Source Serif 4 italic — the editorial voice */}
            <h1 className="text-display text-[2.75rem] font-normal text-foreground sm:text-[3.5rem] lg:text-[4rem] lg:leading-[1.05]">
              {headline}
            </h1>

            {/* Thin accent rule under the headline — a typographic pause */}
            <div className="mt-6 h-px w-12 bg-accent" aria-hidden="true" />

            <p className="mt-6 max-w-[40ch] text-[16px] leading-[1.75] text-muted sm:text-[17px]">
              {subtext}
            </p>

            <div className="mt-9 flex flex-wrap items-center gap-4">
              <Button size="lg" asChild>
                <Link href={primaryCta.href}>{primaryCta.label}</Link>
              </Button>

              {secondaryCta && (
                <Link
                  href={secondaryCta.href}
                  className="group inline-flex items-center gap-1.5 text-[14px] font-medium text-muted transition-colors duration-[var(--duration-fast)] hover:text-foreground"
                >
                  {secondaryCta.label}
                  <ArrowRight
                    size={14}
                    className="transition-transform duration-[var(--duration-fast)] group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </Link>
              )}
            </div>
          </div>

          {/* Right: visual column */}
          <div className="relative">
            {visual ?? <HeroVisual />}
          </div>

        </div>
      </Container>
    </div>
  );
}

/**
 * HeroVisual — editorial abstract representation of the TalentLens product.
 *
 * Deliberately not a fabricated screenshot. Instead: a layered composition
 * of surface panels at different elevations, using system tokens only, that
 * suggests the product's information density without inventing fake data.
 *
 * Replace with a real product screenshot (1200×900) when available.
 */
export function HeroVisual() {
  return (
    <div className="relative aspect-[4/3.2] w-full">

      {/* Base card — the main "window" */}
      <div className="absolute inset-0 overflow-hidden rounded-xl border border-border bg-surface shadow-xl">

        {/* Window chrome */}
        <div className="flex items-center gap-1.5 border-b border-border bg-surface-raised px-4 py-3">
          <span className="h-2.5 w-2.5 rounded-full bg-border-strong" aria-hidden="true" />
          <span className="h-2.5 w-2.5 rounded-full bg-border-strong" aria-hidden="true" />
          <span className="h-2.5 w-2.5 rounded-full bg-border-strong" aria-hidden="true" />
          <span className="ml-3 h-2 w-28 rounded-full bg-border opacity-60" aria-hidden="true" />
        </div>

        {/* Content layout suggestion */}
        <div className="grid h-full grid-cols-[72px_1fr] ">

          {/* Sidebar suggestion */}
          <div className="border-r border-border bg-surface-raised px-2 py-4">
            <div className="mb-3 h-6 w-6 rounded-md bg-accent/20 mx-auto" aria-hidden="true" />
            {[...Array(4)].map((_, i) => (
              <div
                key={i}
                className="mx-auto mb-2 h-5 w-6 rounded-sm bg-border"
                aria-hidden="true"
              />
            ))}
          </div>

          {/* Main area suggestion */}
          <div className="p-5 space-y-4">
            {/* Page header */}
            <div className="flex items-center justify-between">
              <div className="h-3 w-28 rounded-full bg-foreground/15" aria-hidden="true" />
              <div className="h-6 w-20 rounded-md bg-accent/80" aria-hidden="true" />
            </div>

            {/* Stat row */}
            <div className="grid grid-cols-3 gap-3 pt-1">
              {[
                { w: 'w-12', color: 'bg-accent/20' },
                { w: 'w-10', color: 'bg-success/20' },
                { w: 'w-8',  color: 'bg-warning/20' },
              ].map((stat, i) => (
                <div key={i} className="rounded-lg border border-border bg-surface p-3" aria-hidden="true">
                  <div className={`h-5 rounded ${stat.color} ${stat.w}`} />
                  <div className="mt-2 h-2 w-full rounded-full bg-border" />
                </div>
              ))}
            </div>

            {/* List rows — candidate cards */}
            <div className="space-y-2 pt-1">
              {[...Array(3)].map((_, i) => (
                <div
                  key={i}
                  className="flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5"
                  aria-hidden="true"
                >
                  <div className="h-7 w-7 shrink-0 rounded-full bg-surface-inset" />
                  <div className="flex-1 space-y-1.5">
                    <div className={`h-2 rounded-full bg-foreground/15 ${i === 0 ? 'w-28' : i === 1 ? 'w-24' : 'w-32'}`} />
                    <div className="h-1.5 w-16 rounded-full bg-border" />
                  </div>
                  <div className={`h-5 w-14 rounded-full text-[10px] ${i === 0 ? 'bg-success/15 border border-success/20' : i === 1 ? 'bg-accent/15 border border-accent/20' : 'bg-warning/15 border border-warning/20'}`} />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Floating accent panel — overlapping depth element */}
      <div
        aria-hidden="true"
        className="absolute -right-4 -bottom-4 w-48 rounded-xl border border-border bg-surface p-4 shadow-lg"
      >
        <p className="text-[9px] font-medium uppercase tracking-[0.12em] text-muted">AI Score</p>
        <div className="mt-2 flex items-end gap-1">
          <span className="text-figure text-[22px] font-semibold text-foreground leading-none">87</span>
          <span className="mb-0.5 text-[10px] text-muted">/100</span>
        </div>
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-inset">
          <div className="h-full w-[87%] rounded-full bg-accent" />
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-success" />
          <span className="text-[9px] text-muted">Strong technical fit</span>
        </div>
      </div>

    </div>
  );
}
