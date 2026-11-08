import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, renderHook } from '@testing-library/react';

let mockPathname = '/admin/monitor';
vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({ locale: 'vi', t: (key: string) => key, setLocale: vi.fn() }),
}));

let mockUser: { email: string; roles: string[] } | null = null;
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ user: mockUser, isAuthenticated: true, restoreSession: vi.fn() }),
}));

import { useVisibleNavItems } from '@/lib/nav-items';
import { AdminNav } from '@/components/admin/admin-nav';
import {
  ADMIN_NAV_GROUPS,
  LEGACY_ADMIN_REDIRECTS,
  findAdminNavGroup,
} from '@/features/admin/nav-groups';
import nextConfig from '@/next.config';

function hrefsFor(roles: string[]): string[] {
  mockUser = { email: 'u@example.com', roles };
  const { result } = renderHook(() => useVisibleNavItems());
  return result.current.map((i) => i.href);
}

describe('admin sidebar entries (AC1.1)', () => {
  it('admin sees exactly the 6 console groups', () => {
    expect(hrefsFor(['admin'])).toEqual([
      '/admin/monitor',
      '/admin/incidents',
      '/admin/people',
      '/admin/config',
      '/admin/analytics',
      '/question-bank',
    ]);
  });

  it('recruiter menu is unchanged', () => {
    expect(hrefsFor(['recruiter'])).toEqual([
      '/dashboard',
      '/jobs',
      '/candidates',
      '/invitations',
      '/mail',
      '/interviews',
      '/reports',
      '/settings',
    ]);
  });

  it('candidate menu is unchanged', () => {
    expect(hrefsFor(['candidate'])).toEqual(['/candidate']);
  });
});

describe('AdminNav contextual tabs (AC1.2)', () => {
  beforeEach(() => {
    mockUser = { email: 'a@example.com', roles: ['admin'] };
  });

  it('on /admin/monitor/pipeline shows only the 5 monitor tabs, pipeline active', () => {
    mockPathname = '/admin/monitor/pipeline';
    render(<AdminNav />);
    const links = screen.getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '/admin/monitor',
      '/admin/monitor/infrastructure',
      '/admin/monitor/pipeline',
      '/admin/monitor/mail',
      '/admin/monitor/sessions',
    ]);
    const active = links.filter((l) => l.getAttribute('aria-current') === 'page');
    expect(active.map((l) => l.getAttribute('href'))).toEqual(['/admin/monitor/pipeline']);
  });

  it('overview tab is active only on the exact group root', () => {
    mockPathname = '/admin/monitor';
    render(<AdminNav />);
    const active = screen
      .getAllByRole('link')
      .filter((l) => l.getAttribute('aria-current') === 'page');
    expect(active.map((l) => l.getAttribute('href'))).toEqual(['/admin/monitor']);
  });

  it('renders nothing outside the console groups', () => {
    mockPathname = '/question-bank';
    const { container } = render(<AdminNav />);
    expect(container.innerHTML).toBe('');
  });

  it('every group link lives under its group prefix', () => {
    for (const g of ADMIN_NAV_GROUPS) {
      for (const l of g.links) expect(findAdminNavGroup(l.href)?.key).toBe(g.key);
    }
  });
});

describe('legacy route redirects (AC1.3)', () => {
  it('next.config redirects all 7 old routes temporarily to their new home', async () => {
    const redirects = await nextConfig.redirects!();
    expect(redirects).toHaveLength(7);
    expect(redirects).toContainEqual({
      source: '/admin/dead-letters',
      destination: '/admin/incidents/dead-letters',
      permanent: false,
    });
    for (const r of LEGACY_ADMIN_REDIRECTS) {
      // Destinations must be real console routes, never another legacy path.
      expect(findAdminNavGroup(r.destination)).toBeDefined();
      expect(LEGACY_ADMIN_REDIRECTS.some((x) => x.source === r.destination)).toBe(false);
    }
  });
});
