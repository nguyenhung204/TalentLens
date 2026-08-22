'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SidebarSimple } from '@phosphor-icons/react';
import { motion, AnimatePresence } from 'motion/react';
import { useUiStore } from '@/stores/ui-store';
import { useI18n } from '@/lib/i18n';
import { useVisibleNavItems, isNavItemActive } from '@/lib/nav-items';
import { BrandMark } from './brand-mark';

const SIDEBAR_WIDTH_COLLAPSED = 52;
const SIDEBAR_WIDTH_EXPANDED  = 224;

/**
 * Authenticated sidebar — editorial navigation shell.
 *
 * Design intent:
 * - The sidebar is the structural spine of the product. It must feel
 *   settled and authoritative, never decorative.
 * - Expanded: BrandMark lockup at the top (logo + wordmark), then nav items
 *   as text links with a left-flush accent strip for the active state —
 *   not a filled pill, a vertical rule. This is the editorial "column marker"
 *   device: structure through line, not fill.
 * - Collapsed: icon-only with a subtle centered dot for the active item.
 *   The BrandMark renders compact (glyph only).
 * - Motion: the width transition is slow enough to feel deliberate (220ms),
 *   not a flash. Text fades in with a short x-offset.
 * - The toggle button uses the same SidebarSimple icon, rotated 180° when
 *   expanded — a single icon, two states, no label change ambiguity.
 */
export function Sidebar() {
  const pathname      = usePathname();
  const { t }         = useI18n();
  const { sidebarExpanded, toggleSidebar } = useUiStore();
  const visibleItems  = useVisibleNavItems();

  return (
    <motion.aside
      aria-label="Main navigation"
      className="hidden h-full shrink-0 flex-col overflow-hidden border-r border-border bg-surface lg:flex"
      animate={{ width: sidebarExpanded ? SIDEBAR_WIDTH_EXPANDED : SIDEBAR_WIDTH_COLLAPSED }}
      transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
      style={{ width: sidebarExpanded ? SIDEBAR_WIDTH_EXPANDED : SIDEBAR_WIDTH_COLLAPSED }}
    >

      {/* ── Brand lockup ─────────────────────────────────────────────── */}
      <div
        className={`flex h-14 shrink-0 items-center border-b border-border ${
          sidebarExpanded ? 'px-4' : 'justify-center px-0'
        }`}
      >
        <AnimatePresence initial={false} mode="wait">
          {sidebarExpanded ? (
            <motion.div
              key="expanded-brand"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
            >
              <BrandMark size="sm" />
            </motion.div>
          ) : (
            <motion.div
              key="collapsed-brand"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
            >
              <BrandMark size="sm" compact />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* ── Nav items ────────────────────────────────────────────────── */}
      <nav className="flex flex-1 flex-col gap-0.5 px-2 py-3" aria-label="App navigation">
        {visibleItems.map((item) => {
          const isActive = isNavItemActive(pathname, item.href);
          const Icon     = item.icon;

          return (
            <Link
              key={item.href}
              href={item.href}
              title={!sidebarExpanded ? t(item.labelKey as 'nav.campaigns') : undefined}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative flex items-center gap-3 rounded-md px-2.5 py-2 transition-colors duration-[var(--duration-fast)] ${
                isActive
                  ? 'bg-accent/8 text-foreground'
                  : 'text-muted hover:bg-surface-raised hover:text-foreground'
              }`}
            >
              {/* Active left-edge rule — editorial column marker */}
              {isActive && (
                <span
                  className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-accent"
                  aria-hidden="true"
                />
              )}

              <Icon
                size={16}
                weight={isActive ? 'fill' : 'regular'}
                aria-hidden="true"
                className="shrink-0"
              />

              <AnimatePresence initial={false}>
                {sidebarExpanded && (
                  <motion.span
                    className="overflow-hidden whitespace-nowrap text-[13px] font-medium"
                    initial={{ opacity: 0, x: -4 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -4 }}
                    transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                  >
                    {t(item.labelKey as 'nav.campaigns')}
                  </motion.span>
                )}
              </AnimatePresence>

              {/* Collapsed active indicator: small accent dot */}
              {!sidebarExpanded && isActive && (
                <span
                  className="absolute bottom-1 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-accent"
                  aria-hidden="true"
                />
              )}
            </Link>
          );
        })}
      </nav>

      {/* ── Collapse toggle ──────────────────────────────────────────── */}
      <div className="border-t border-border px-2 py-2.5">
        <button
          type="button"
          onClick={toggleSidebar}
          title={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
          aria-label={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
          className="flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-muted transition-colors duration-[var(--duration-fast)] hover:bg-surface-raised hover:text-foreground"
        >
          <motion.span
            animate={{ rotate: sidebarExpanded ? 0 : 180 }}
            transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
            className="shrink-0"
          >
            <SidebarSimple size={16} aria-hidden="true" />
          </motion.span>

          <AnimatePresence initial={false}>
            {sidebarExpanded && (
              <motion.span
                className="overflow-hidden whitespace-nowrap text-[13px] font-medium"
                initial={{ opacity: 0, x: -4 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -4 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
              >
                Collapse
              </motion.span>
            )}
          </AnimatePresence>
        </button>
      </div>

    </motion.aside>
  );
}
