'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { List, X } from '@phosphor-icons/react';
import { motion, AnimatePresence } from 'motion/react';
import { MARKETING_NAV } from '@/lib/site-config';
import { Button } from '@/components/ui/button';
import { BrandMark } from '@/components/brand-mark';
import { Container } from './container';

/**
 * Editorial site header.
 *
 * Design intent:
 * - Clean Swiss-grid proportions: exact 64px height, precise alignment.
 * - Two visual states: transparent (at page top) → frosted white (on scroll).
 *   The transition is slow and deliberate — not a flash, a reveal.
 * - Navigation uses plain text links with no background hover pill:
 *   editorial publications navigate by type weight and color shift alone.
 * - A single thin rule appears at the bottom only when scrolled, keeping
 *   the hero feeling open when the page is fresh.
 * - CTAs: "Sign in" (ghost) + "Get started" (primary) — minimal pair,
 *   no third action.
 */
export function SiteHeader() {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Close mobile menu on route change
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  return (
    <header
      className={`sticky top-0 z-40 transition-all duration-300 ${
        scrolled
          ? 'bg-surface/96 backdrop-blur-md border-b border-border'
          : 'bg-transparent border-b border-transparent'
      }`}
    >
      <Container className="flex h-16 items-center justify-between">

        {/* Brand */}
        <Link
          href="/"
          className="shrink-0 transition-opacity duration-[var(--duration-fast)] hover:opacity-80"
          aria-label="TalentLens home"
        >
          <BrandMark />
        </Link>

        {/* Desktop nav — editorial text links, no pill backgrounds */}
        <nav
          className="hidden items-center gap-0 lg:flex"
          aria-label="Marketing navigation"
        >
          {MARKETING_NAV.map((item) => {
            const isActive = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? 'page' : undefined}
                className={`relative px-4 py-2 text-[13px] font-medium transition-colors duration-[var(--duration-fast)] ${
                  isActive
                    ? 'text-foreground'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                {item.label}
                {/* Active: a precise 2px underline rule, not a background pill */}
                {isActive && (
                  <span
                    className="absolute bottom-0 left-4 right-4 h-px bg-accent"
                    aria-hidden
                  />
                )}
              </Link>
            );
          })}
        </nav>

        {/* Desktop CTAs */}
        <div className="hidden items-center gap-2 lg:flex">
          <Button variant="ghost" size="sm" asChild>
            <Link href="/login">Sign in</Link>
          </Button>
          <Button size="sm" asChild>
            <Link href="/register">Get started</Link>
          </Button>
        </div>

        {/* Mobile toggle */}
        <button
          type="button"
          onClick={() => setMobileOpen((v) => !v)}
          aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={mobileOpen}
          aria-controls="mobile-nav"
          className="flex items-center justify-center rounded-md p-2 text-muted transition-colors duration-[var(--duration-fast)] hover:text-foreground lg:hidden"
        >
          {mobileOpen
            ? <X size={20} weight="regular" aria-hidden="true" />
            : <List size={20} weight="regular" aria-hidden="true" />
          }
        </button>
      </Container>

      {/* Mobile menu — editorial slide-down */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            id="mobile-nav"
            role="navigation"
            aria-label="Mobile navigation"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="border-t border-border bg-surface lg:hidden"
          >
            <Container className="flex flex-col py-5">
              {/* Nav links */}
              <nav className="flex flex-col gap-0.5">
                {MARKETING_NAV.map((item) => {
                  const isActive = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`rounded-md px-3 py-2.5 text-[14px] font-medium transition-colors duration-[var(--duration-fast)] ${
                        isActive
                          ? 'text-foreground bg-surface-raised'
                          : 'text-muted hover:text-foreground hover:bg-surface-raised'
                      }`}
                    >
                      {item.label}
                    </Link>
                  );
                })}
              </nav>

              {/* CTA row */}
              <div className="mt-5 flex flex-col gap-2.5 border-t border-border pt-5">
                <Button variant="secondary" size="md" asChild className="w-full">
                  <Link href="/login">Sign in</Link>
                </Button>
                <Button size="md" asChild className="w-full">
                  <Link href="/register">Get started</Link>
                </Button>
              </div>
            </Container>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
}
