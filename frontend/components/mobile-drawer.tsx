'use client';

import { useEffect, useCallback } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { X } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useVisibleNavItems, isNavItemActive } from '@/lib/nav-items';
import { BrandMark } from '@/components/brand-mark';

interface MobileDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

export function MobileDrawer({ isOpen, onClose }: MobileDrawerProps) {
  const pathname = usePathname();
  const { t } = useI18n();
  const visibleItems = useVisibleNavItems();

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    },
    [onClose],
  );

  useEffect(() => {
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [isOpen, handleKeyDown]);

  return (
    <>
      <div
        className={`fixed inset-0 z-50 bg-black/40 transition-opacity duration-[var(--duration-base)] ${isOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('a11y.navMenu')}
        className={`fixed inset-y-0 left-0 z-50 w-64 border-r border-border bg-surface shadow-lg transition-transform duration-[var(--duration-base)] ${isOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex h-14 items-center justify-between border-b border-border px-4">
          <BrandMark />
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
          >
            <X size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>
        <nav className="flex flex-col gap-0.5 px-3 py-4" aria-label={t('a11y.mainNav')}>
          {visibleItems.map((item) => {
            const isActive = isNavItemActive(pathname, item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onClose}
                className={`flex items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-colors duration-[var(--duration-fast)] ${
                  isActive
                    ? 'bg-accent/10 text-accent'
                    : 'text-muted hover:bg-surface-raised hover:text-foreground'
                }`}
                aria-current={isActive ? 'page' : undefined}
              >
                <Icon
                  size={18}
                  weight={isActive ? 'fill' : 'regular'}
                  aria-hidden="true"
                />
                <span>{t(item.labelKey as 'nav.campaigns')}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </>
  );
}
