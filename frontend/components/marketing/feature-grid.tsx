import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Container, SectionLabel } from './container';

export interface FeatureItem {
  icon: ReactNode;
  title: string;
  description: string;
  accent?: boolean;
}

/**
 * Editorial feature grid.
 *
 * Design intent:
 * - No icon-in-a-tinted-square formula — that pattern reads as generic SaaS.
 *   Instead: a thin accent rule above each card's title, an editorial
 *   "kicker" device from print design that creates vertical rhythm without
 *   color noise.
 * - Items are deliberately text-heavy. The editorial direction trusts that
 *   visitors who care about a serious hiring tool will read.
 * - One "featured" item (accent=true) gets a full accent background — a
 *   single emphatic moment, not a sea of tinted cards.
 * - Icons are rendered at the bottom-right corner of featured cards as a
 *   large, low-opacity background glyph — purely atmospheric, not
 *   functional.
 */
export function FeatureGrid({
  eyebrow,
  title,
  description,
  items,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  items: FeatureItem[];
}) {
  return (
    <Container>
      {/* Section header */}
      <div className="max-w-2xl">
        {eyebrow && <SectionLabel className="mb-4">{eyebrow}</SectionLabel>}
        <h2 className="text-[1.875rem] font-semibold tracking-tight text-foreground sm:text-[2.25rem] leading-[1.15]">
          {title}
        </h2>
        {description && (
          <p className="mt-4 text-[15px] leading-[1.7] text-muted">{description}</p>
        )}
      </div>

      {/* Feature cards */}
      <div className="mt-14 grid grid-cols-1 gap-px bg-border sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <FeatureCard key={item.title} item={item} />
        ))}
      </div>
    </Container>
  );
}

function FeatureCard({ item }: { item: FeatureItem }) {
  if (item.accent) {
    return (
      <div className="relative overflow-hidden bg-accent p-8">
        {/* Large background glyph */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-2 -bottom-2 text-white/10 [&>svg]:h-24 [&>svg]:w-24"
        >
          {item.icon}
        </div>
        {/* Eyebrow rule */}
        <div className="mb-5 h-px w-8 bg-white/40" aria-hidden="true" />
        <h3 className="text-[15px] font-semibold text-white">{item.title}</h3>
        <p className="mt-2.5 text-[13px] leading-[1.65] text-white/75">{item.description}</p>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'group relative bg-surface p-8 transition-colors duration-[var(--duration-base)] hover:bg-surface-raised',
      )}
    >
      {/* Editorial kicker rule — appears on hover, slides in */}
      <div
        aria-hidden="true"
        className="mb-5 h-px w-8 bg-border transition-all duration-[var(--duration-base)] group-hover:w-12 group-hover:bg-accent"
      />
      {/* Icon — small, restrained */}
      <div className="mb-4 text-accent [&>svg]:h-5 [&>svg]:w-5">
        {item.icon}
      </div>
      <h3 className="text-[15px] font-semibold text-foreground">{item.title}</h3>
      <p className="mt-2.5 text-[13px] leading-[1.65] text-muted">{item.description}</p>
    </div>
  );
}

/**
 * FeatureRow — a horizontal two-column feature layout for the
 * "for recruiters / for candidates" split section.
 */
export function FeatureRow({
  items,
}: {
  items: { title: string; description: string; cta: { label: string; href: string } }[];
}) {
  return (
    <Container>
      <div className="grid grid-cols-1 gap-px bg-border lg:grid-cols-2">
        {items.map((item) => (
          <div key={item.title} className="bg-surface p-10 lg:p-12">
            <h3 className="text-[18px] font-semibold text-foreground">{item.title}</h3>
            <p className="mt-3 max-w-[38ch] text-[14px] leading-[1.7] text-muted">
              {item.description}
            </p>
            <a
              href={item.cta.href}
              className="group mt-6 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent transition-colors duration-[var(--duration-fast)] hover:text-accent-hover"
            >
              {item.cta.label}
              <span
                aria-hidden="true"
                className="transition-transform duration-[var(--duration-fast)] group-hover:translate-x-0.5"
              >
                →
              </span>
            </a>
          </div>
        ))}
      </div>
    </Container>
  );
}
