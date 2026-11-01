'use client';

import Link from 'next/link';
import { List } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { LanguageSwitcher } from './language-switcher';
import { UserMenu } from './user-menu';
import { BrandMark } from './brand-mark';

interface TopbarProps {
  onMenuToggle?: () => void;
  hideMenuToggle?: boolean;
}

/**
 * Authenticated app topbar — editorial product shell.
 *
 * Design intent:
 * - Exact 56px height: tall enough to be comfortable, compact enough to
 *   give maximum vertical space to the content below.
 * - Left: BrandMark (glyph + wordmark on lg, glyph-only handled by mobile
 *   drawer pattern). Hamburger only shown on mobile when sidebar is active.
 * - Right: LanguageSwitcher + UserMenu — restrained utility cluster.
 * - The border-b is the only structural separator — no background gradients,
 *   no drop shadow, no elevated z-layer effect. The surface is flat and clean.
 * - Same bg-surface token as the sidebar, creating a visually unified chrome
 *   band across the full top of the viewport.
 */
export function Topbar({ onMenuToggle, hideMenuToggle = false }: TopbarProps) {
  const { t } = useI18n();
  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-surface px-4 lg:px-5">

      <div className="flex items-center gap-3">
        {/* Hamburger — mobile only when sidebar is used */}
        {!hideMenuToggle && (
          <button
            type="button"
            onClick={onMenuToggle}
            aria-label={t('a11y.openMenu')}
            className="flex items-center justify-center rounded-md p-1.5 text-muted transition-colors duration-[var(--duration-fast)] hover:bg-surface-raised hover:text-foreground lg:hidden"
          >
            <List size={18} weight="regular" aria-hidden="true" />
          </button>
        )}

        {/* BrandMark: links back to landing page */}
        <Link
          href="/"
          aria-label={t('a11y.home')}
          className="transition-opacity duration-[var(--duration-fast)] hover:opacity-75"
        >
          <BrandMark size="sm" />
        </Link>
      </div>

      {/* Right cluster — utility controls only, no nav items */}
      <div className="flex items-center gap-0.5">
        <LanguageSwitcher />
        <UserMenu />
      </div>

    </header>
  );
}
