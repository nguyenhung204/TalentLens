'use client';

import type { ElementType } from 'react';
import {
  House,
  Briefcase,
  Question,
  UsersThree,
  ChartBar,
  SlidersHorizontal,
  EnvelopeSimple,
  PaperPlaneTilt,
  Gauge,
  VideoCamera,
  FileText,
  Pulse,
  WarningCircle,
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
  { href: '/dashboard', labelKey: 'nav.dashboard', icon: Gauge, hrOnly: true },
  { href: '/jobs', labelKey: 'nav.jobs', icon: Briefcase, hrOnly: true },
  { href: '/candidates', labelKey: 'nav.candidates', icon: UsersThree, hrOnly: true },
  { href: '/invitations', labelKey: 'nav.invitations', icon: PaperPlaneTilt, hrOnly: true },
  { href: '/mail', labelKey: 'nav.mail', icon: EnvelopeSimple, hrOnly: true },
  { href: '/interviews', labelKey: 'nav.interviews', icon: VideoCamera, hrOnly: true },
  { href: '/reports', labelKey: 'nav.reports', icon: FileText, hrOnly: true },
  { href: '/settings', labelKey: 'nav.settings', icon: SlidersHorizontal, hrOnly: true },
  { href: '/candidate', labelKey: 'nav.home', icon: House, candidateOnly: true },
  // Admin: one entry per console group (URL prefix). The group's own tabs
  // live in components/admin/admin-nav.tsx (features/admin/nav-groups.ts).
  { href: '/admin/monitor', labelKey: 'adminConsole.nav.monitor', icon: Pulse, adminOnly: true },
  { href: '/admin/incidents', labelKey: 'adminConsole.nav.incidents', icon: WarningCircle, adminOnly: true },
  { href: '/admin/people', labelKey: 'adminConsole.nav.people', icon: UsersThree, adminOnly: true },
  { href: '/admin/config', labelKey: 'adminConsole.nav.config', icon: SlidersHorizontal, adminOnly: true },
  { href: '/admin/analytics', labelKey: 'adminConsole.nav.analytics', icon: ChartBar, adminOnly: true },
  { href: '/question-bank', labelKey: 'nav.questionBank', icon: Question, adminOnly: true },
];

/** Resolves NAV_ITEMS against the current user's role, identically for Sidebar and MobileDrawer. */
export function useVisibleNavItems(): NavItem[] {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.roles?.includes('admin') ?? false;
  // An administrator may also carry a recruiter role in the database, but
  // their workspace must stay operationally separate from HR.
  const isHr = !isAdmin && (user?.roles?.includes('recruiter') ?? false);

  return NAV_ITEMS.filter((item) => {
    if (item.adminOnly) return isAdmin;
    if (item.hrOnly) return isHr;
    if (item.candidateOnly) return !isAdmin && !isHr;
    return true;
  });
}

/** Shared active-route check: exact match or nested sub-route. */
export function isNavItemActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + '/');
}
