'use client';

import { useEffect, useCallback } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { X, House, User, FileArrowUp, Briefcase, Microphone, ChartBar } from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';
import { useI18n } from '@/lib/i18n';

const navItems = [
  { href: '/dashboard', labelKey: 'nav.dashboard', icon: House },
  { href: '/profile', labelKey: 'nav.profile', icon: User },
  { href: '/cv', labelKey: 'nav.cv', icon: FileArrowUp },
  { href: '/job-descriptions', labelKey: 'nav.jobDescriptions', icon: Briefcase },
  { href: '/interview/setup', labelKey: 'nav.interview', icon: Microphone },
  { href: '/admin/analytics', labelKey: 'nav.analytics', icon: ChartBar, adminOnly: true },
] as const;

interface MobileDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

export function MobileDrawer({ isOpen, onClose }: MobileDrawerProps) {
  const pathname = usePathname();
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.roles?.includes('admin') ?? false;
  const visibleItems = navItems.filter((item) => !('adminOnly' in item) || isAdmin);

  const handleKeyDown = useCallback((e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }, [onClose]);

  useEffect(() => {
    if (isOpen) { document.addEventListener('keydown', handleKeyDown); document.body.style.overflow = 'hidden'; }
    return () => { document.removeEventListener('keydown', handleKeyDown); document.body.style.overflow = ''; };
  }, [isOpen, handleKeyDown]);

  return (
    <>
      <div
        className={`fixed inset-0 z-50 bg-black/40 transition-opacity duration-200 ${isOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Navigation menu"
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-surface border-r border-border transition-transform duration-200 ${isOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex h-14 items-center justify-between border-b border-border px-4">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-md bg-accent">
              <span className="text-[10px] font-semibold text-white">AI</span>
            </div>
            <span className="text-sm font-semibold text-foreground">Interview</span>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1.5 text-muted hover:bg-surface-raised hover:text-foreground">
            <X size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>
        <nav className="flex flex-col gap-0.5 px-3 py-4" aria-label="Main navigation">
          {visibleItems.map((item) => {
            const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
            const Icon = item.icon;
            return (
              <Link key={item.href} href={item.href} onClick={onClose}
                className={`flex items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-colors ${isActive ? 'bg-accent-subtle text-accent' : 'text-muted hover:text-foreground hover:bg-surface-raised'}`}
                aria-current={isActive ? 'page' : undefined}>
                <Icon size={18} weight={isActive ? 'fill' : 'regular'} aria-hidden="true" />
                <span>{t(item.labelKey)}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </>
  );
}
