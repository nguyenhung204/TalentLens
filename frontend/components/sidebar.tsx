'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  House,
  Buildings,
  Briefcase,
  Question,
  UsersThree,
  ChartBar,
} from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';
import { useI18n } from '@/lib/i18n';

interface NavItem {
  href: string;
  labelKey: string;
  icon: React.ElementType;
  hrOnly?: boolean;
  candidateOnly?: boolean;
  adminOnly?: boolean;
}

const navItems: NavItem[] = [
  { href: '/campaigns', labelKey: 'nav.campaigns', icon: Briefcase, hrOnly: true },
  { href: '/question-bank', labelKey: 'nav.questionBank', icon: Question, adminOnly: true },
  { href: '/candidates', labelKey: 'nav.candidates', icon: UsersThree, hrOnly: true },
  { href: '/organization', labelKey: 'nav.organization', icon: Buildings, hrOnly: true },
  { href: '/candidate', labelKey: 'nav.home', icon: House, candidateOnly: true },
  { href: '/admin/analytics', labelKey: 'nav.analytics', icon: ChartBar, adminOnly: true },
];

export function Sidebar() {
  const pathname = usePathname();
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);

  const isAdmin = user?.roles?.includes('admin') ?? false;
  const isHr =
    isAdmin ||
    (user?.roles?.includes('recruiter') ?? false);

  const visibleItems = navItems.filter((item) => {
    if (item.adminOnly) return isAdmin;
    if (item.hrOnly) return isHr;
    if (item.candidateOnly) return !isHr;
    return true;
  });

  return (
    <aside
      className="sticky top-14 hidden h-[calc(100vh-3.5rem)] shrink-0 self-start overflow-y-auto border-r border-border bg-surface lg:flex lg:w-56 lg:flex-col"
      aria-label="Main navigation"
    >
      <nav className="flex flex-col gap-0.5 px-3 py-4">
        {visibleItems.map((item) => {
          const isActive =
            pathname === item.href || pathname.startsWith(item.href + '/');
          const Icon = item.icon;

          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium transition-colors ${
                isActive
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted hover:text-foreground hover:bg-foreground/4'
              }`}
              aria-current={isActive ? 'page' : undefined}
            >
              <Icon
                size={18}
                weight={isActive ? 'fill' : 'regular'}
                aria-hidden="true"
              />
              <span>{t(item.labelKey)}</span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
