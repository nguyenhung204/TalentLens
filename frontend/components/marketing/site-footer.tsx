import Link from 'next/link';
import { MARKETING_FOOTER_SECTIONS, SITE_NAME } from '@/lib/site-config';
import { BrandMark } from '@/components/brand-mark';
import { Container } from './container';

/**
 * Editorial site footer.
 *
 * Design intent:
 * - Warm inset surface (surface-editorial) separates it from the page ground
 *   without a heavy background change — a subtle paper-within-paper depth.
 * - Swiss-grid column layout: brand column takes more space on the left,
 *   link columns are tightly set with uppercase eyebrow section labels.
 * - A full-width hairline rule sits above the copyright line — the editorial
 *   "closing rule" motif found in print publications.
 * - No icons, no social links, no decorative elements — typography only.
 */
export function SiteFooter() {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-border bg-surface-editorial">
      <Container className="py-14 lg:py-20">

        {/* Main grid */}
        <div className="grid grid-cols-2 gap-10 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr]">

          {/* Brand column */}
          <div className="col-span-2 lg:col-span-1">
            <BrandMark size="md" />
            <p className="mt-4 max-w-[26ch] text-[13px] leading-relaxed text-muted">
              AI-powered interviews and CV screening for recruiting teams that
              need to move fast without losing rigor.
            </p>
            <p className="mt-6 text-[11px] font-medium tracking-[0.1em] uppercase text-muted/60">
              Built for modern HR
            </p>
          </div>

          {/* Link columns */}
          {MARKETING_FOOTER_SECTIONS.map((section) => (
            <div key={section.title}>
              {/* Eyebrow label */}
              <p className="text-eyebrow mb-4">
                {section.title}
              </p>
              <ul className="space-y-2.5">
                {section.links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      className="text-[13px] text-foreground/70 transition-colors duration-[var(--duration-fast)] hover:text-foreground"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {/* Closing rule + copyright */}
        <div className="mt-12 flex flex-col items-start gap-2 border-t border-border pt-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[11px] text-muted/60">
            © {year} {SITE_NAME}. All rights reserved.
          </p>
          <nav
            aria-label="Legal links"
            className="flex items-center gap-5"
          >
            {[
              { href: '/privacy', label: 'Privacy' },
              { href: '/terms', label: 'Terms' },
            ].map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="text-[11px] text-muted/60 transition-colors duration-[var(--duration-fast)] hover:text-muted"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>

      </Container>
    </footer>
  );
}
