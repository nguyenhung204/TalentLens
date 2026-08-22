import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { Button } from '@/components/ui/button';
import { Container } from './container';

/**
 * Editorial CTA band — the page's closing statement.
 *
 * Design intent:
 * - Ink-dark background (--ink) rather than solid accent: the brand-colour
 *   accent band is common across all SaaS tools. A deep editorial ink tone
 *   is more distinctive, more premium, and allows the accent to appear as a
 *   bright accent *on* the dark ground rather than being the ground itself.
 * - Asymmetric layout: headline left-aligned (editorial) with the CTA
 *   beside it on wide screens — not centered.
 * - A thin accent rule above the headline functions as an editorial opener.
 * - Secondary link uses the text-arrow pattern from the hero, consistent.
 */
export function CtaBand({
  title,
  description,
  ctaLabel,
  ctaHref,
  secondaryLabel,
  secondaryHref,
}: {
  title: string;
  description?: string;
  ctaLabel: string;
  ctaHref: string;
  secondaryLabel?: string;
  secondaryHref?: string;
}) {
  return (
    <Container>
      <div className="overflow-hidden rounded-xl bg-ink px-10 py-14 sm:px-14 lg:px-16">
        <div className="flex flex-col gap-10 lg:flex-row lg:items-end lg:justify-between">

          {/* Text side */}
          <div className="max-w-xl">
            {/* Editorial opener rule */}
            <div className="mb-5 h-px w-10 bg-accent" aria-hidden="true" />
            <h2 className="text-[1.875rem] font-semibold tracking-tight text-white leading-[1.2] sm:text-[2.25rem]">
              {title}
            </h2>
            {description && (
              <p className="mt-4 text-[15px] leading-[1.7] text-white/60">
                {description}
              </p>
            )}
          </div>

          {/* CTA side */}
          <div className="flex shrink-0 flex-wrap items-center gap-4">
            <Button
              size="lg"
              variant="inverse"
              asChild
            >
              <Link href={ctaHref}>{ctaLabel}</Link>
            </Button>

            {secondaryLabel && secondaryHref && (
              <Link
                href={secondaryHref}
                className="group inline-flex items-center gap-1.5 text-[14px] font-medium text-white/60 transition-colors duration-[var(--duration-fast)] hover:text-white"
              >
                {secondaryLabel}
                <ArrowRight
                  size={14}
                  className="transition-transform duration-[var(--duration-fast)] group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </Link>
            )}
          </div>

        </div>
      </div>
    </Container>
  );
}
