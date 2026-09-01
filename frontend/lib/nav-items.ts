'use client';

import type { ElementType } from 'react';
import {
  House,
  Buildings,
  Briefcase,
  Question,
  UsersThree,
  ChartBar,
  SlidersHorizontal,
} from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';

export interface NavItem {
  href: string;
  labelKey: string;
  icon: ElementType;
  hrOnly?: boolean;
  candidateOnly?: boolean;
  adminOnly?: boolean;
}

/**
 * Single source of truth for primary navigation. Previously duplicated
 * verbatim between Sidebar and MobileDrawer — that drift is exactly how the
 * two surfaces could silently disagree on labels/hrefs/role-gating. Do not
 * reintroduce a second copy of this list.
 */
export const NAV_ITEMS: NavItem[] = [
  { href: '/campaigns', labelKey: 'nav.campaigns', icon: Briefcase, hrOnly: true },
  { href: '/question-bank', labelKey: 'nav.questionBank', icon: Question, adminOnly: true },
  { href: '/candidates', labelKey: 'nav.candidates', icon: UsersThree, hrOnly: true },
  { href: '/organization', labelKey: 'nav.organization', icon: Buildings, hrOnly: true },
  { href: '/candidate', labelKey: 'nav.home', icon: House, candidateOnly: true },
  { href: '/admin/analytics', labelKey: 'nav.analytics', icon: ChartBar, adminOnly: true },
  { href: '/admin/settings', labelKey: 'nav.settings', icon: SlidersHorizontal, adminOnly: true },
];

/** Resolves NAV_ITEMS against the current user's role, identically for Sidebar and MobileDrawer. */
export function useVisibleNavItems(): NavItem[] {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.roles?.includes('admin') ?? false;
  const isHr = isAdmin || (user?.roles?.includes('recruiter') ?? false);

  return NAV_ITEMS.filter((item) => {
    if (item.adminOnly) return isAdmin;
    if (item.hrOnly) return isHr;
    if (item.candidateOnly) return !isHr;
    return true;
  });
}

/** Shared active-route check: exact match or nested sub-route. */
export function isNavItemActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + '/');
}
