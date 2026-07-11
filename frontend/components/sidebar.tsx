'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  House,
  User,
  FileArrowUp,
  Briefcase,
  Microphone,
  ChartBar,
} from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';
import { useI18n } from '@/lib/i18n';

interface NavItem {
  href: string;
  labelKey: string;
  icon: React.ElementType;
  adminOnly?: boolean;
}

const navItems: NavItem[] = [
  { href: '/dashboard', labelKey: 'nav.dashboard', icon: House },
  { href: '/profile', labelKey: 'nav.profile', icon: User },
  { href: '/cv', labelKey: 'nav.cv', icon: FileArrowUp },
  { href: '/job-descriptions', labelKey: 'nav.jobDescriptions', icon: Briefcase },
  { href: '/interview/setup', labelKey: 'nav.interview', icon: Microphone },
  { href: '/admin/analytics', labelKey: 'nav.analytics', icon: ChartBar, adminOnly: true },
];

export function Sidebar() {
  const pathname = usePathname();
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);

  const isAdmin = user?.roles?.includes('admin') ?? false;
  const visibleItems = navItems.filter((item) => !item.adminOnly || isAdmin);

  return (
    <aside
      className="hidden lg:flex lg:w-56 lg:flex-col lg:border-r lg:border-border lg:bg-surface"
      aria-label="Main navigation"
    >
      <nav className="flex flex-1 flex-col gap-0.5 px-3 py-4">
        {visibleItems.map((item) => {
          const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
          const Icon = item.icon;

          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-colors ${
                isActive
                  ? 'bg-accent-subtle text-accent'
                  : 'text-muted hover:text-foreground hover:bg-surface-raised'
              }`}
              aria-current={isActive ? 'page' : undefined}
            >
              <Icon size={18} weight={isActive ? 'fill' : 'regular'} aria-hidden="true" />
              <span>{t(item.labelKey)}</span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
