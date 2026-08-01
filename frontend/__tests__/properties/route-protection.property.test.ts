import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { render, waitFor } from '@testing-library/react';
import React from 'react';

/**
 * Property-based tests for navigation active state and route protection.
 * Feature: full-frontend-platform
 */

// Navigation items visible to an admin user (HR + admin items)
const navItems = [
  { href: '/campaigns', labelKey: 'nav.campaigns' },
  { href: '/question-bank', labelKey: 'nav.questionBank' },
  { href: '/candidates', labelKey: 'nav.candidates' },
  { href: '/organization', labelKey: 'nav.organization' },
  { href: '/admin/analytics', labelKey: 'nav.analytics' },
];

// Public routes that do not require authentication
const publicRoutes = ['/login', '/register', '/forgot-password'];

// Mock next/navigation - usePathname will be controlled per test
let mockPathname = '/dashboard';
const mockReplace = vi.fn();
const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
  }),
}));

// Mock phosphor icons
vi.mock('@phosphor-icons/react', () => ({
  House: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon', ...props }),
  User: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon', ...props }),
  Buildings: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon', ...props }),
  Question: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon', ...props }),
  UsersThree: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon', ...props }),
  Briefcase: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon', ...props }),
  Microphone: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon', ...props }),
  ChartBar: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon', ...props }),
  SpinnerGap: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'spinner', ...props }),
}));

// Mock i18n
vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({
    locale: 'en',
    t: (key: string) => key,
    setLocale: vi.fn(),
  }),
  I18nProvider: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));

// Mock auth store
let mockUser: { email: string; roles: string[] } | null = { email: 'test@example.com', roles: ['admin'] };
let mockIsAuthenticated = true;

// The session cookie is httpOnly, so restoreSession resolves to whether the
// API recognised the caller rather than reading a token from storage.
const mockRestoreSession = vi.fn(async () => mockIsAuthenticated);

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: Record<string, unknown>) => unknown) => {
    const state = {
      user: mockUser,
      isAuthenticated: mockIsAuthenticated,
      restoreSession: mockRestoreSession,
    };
    return selector(state);
  },
}));

vi.mock('@/lib/api-client', () => ({
  apiFetch: vi.fn(),
  fetchSession: vi.fn(async () => (mockIsAuthenticated ? mockUser : null)),
  refreshSession: vi.fn(async () => null),
  endSession: vi.fn(async () => undefined),
  redirectToLogin: vi.fn(),
}));

describe('Property 19: Navigation active state', () => {
  /**
   * Validates: Requirements 14.4
   *
   * For any navigation item in the sidebar menu, when the current route path
   * matches that item's href, the item SHALL have the active visual indicator
   * (aria-current="page"). Items whose href does not match the current route
   * SHALL NOT have the active indicator.
   */

  beforeEach(() => {
    mockUser = { email: 'test@example.com', roles: ['admin'] };
    mockIsAuthenticated = true;
    mockReplace.mockReset();
  });

  it('the link matching the current route has aria-current="page", non-matching links do not', async () => {
    const { Sidebar } = await import('@/components/sidebar');

    // Generate a random nav item to test as the "active" one
    const navItemArb = fc.constantFrom(...navItems);

    fc.assert(
      fc.property(navItemArb, (activeItem) => {
        mockPathname = activeItem.href;

        const { container, unmount } = render(React.createElement(Sidebar));

        const links = container.querySelectorAll('a');

        for (const link of links) {
          const href = link.getAttribute('href');
          if (href === activeItem.href) {
            // The matching link should have aria-current="page"
            expect(link.getAttribute('aria-current')).toBe('page');
            // Should have active styling class
            expect(link.className).toContain('bg-accent/10');
            expect(link.className).toContain('text-accent');
          } else {
            // Non-matching links should NOT have aria-current
            expect(link.getAttribute('aria-current')).toBeNull();
            // Should NOT have active styling class
            expect(link.className).not.toContain('bg-accent/10');
          }
        }

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('sub-routes also activate the parent nav item (startsWith matching)', async () => {
    const { Sidebar } = await import('@/components/sidebar');

    // Generate nav items with sub-path suffixes
    const subRouteArb = fc.tuple(
      fc.constantFrom(...navItems),
      fc.stringMatching(/^\/[a-z][a-z0-9-]{0,10}$/),
    ).map(([item, suffix]) => ({
      item,
      subPath: item.href + suffix,
    }));

    fc.assert(
      fc.property(subRouteArb, ({ item, subPath }) => {
        mockPathname = subPath;

        const { container, unmount } = render(React.createElement(Sidebar));

        const links = container.querySelectorAll('a');

        for (const link of links) {
          const href = link.getAttribute('href');
          if (href === item.href) {
            // The parent link should be marked active for sub-routes
            expect(link.getAttribute('aria-current')).toBe('page');
            expect(link.className).toContain('bg-accent/10');
          } else {
            // Other links should not be active (unless pathname also matches another item's prefix)
            const matchesOther = mockPathname === href || mockPathname.startsWith(href + '/');
            if (!matchesOther) {
              expect(link.getAttribute('aria-current')).toBeNull();
            }
          }
        }

        unmount();
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 21: Route protection redirect', () => {
  /**
   * Validates: Requirements 15.1
   *
   * For any route path that is not in the public set (`/login`, `/register`,
   * `/forgot-password`), attempting to access that path without a live session
   * SHALL result in a redirect to `/login`. Because the session cookie is
   * httpOnly, "no session" is whatever the API reports, not a missing token.
   */

  // Protected route paths outside the public set
  const protectedPathArb = fc
    .array(fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/), {
      minLength: 1,
      maxLength: 3,
    })
    .map((segments) => '/' + segments.join('/'))
    .filter((path) => !publicRoutes.includes(path));

  beforeEach(() => {
    mockReplace.mockReset();
    mockPush.mockReset();
    mockRestoreSession.mockClear();
    mockIsAuthenticated = false;
    sessionStorage.clear();
  });

  afterEach(() => {
    mockIsAuthenticated = true;
  });

  it('accessing any non-public route without a session redirects to /login', async () => {
    const { AuthGuard } = await import('@/components/auth-guard');

    await fc.assert(
      fc.asyncProperty(protectedPathArb, async (protectedPath) => {
        mockReplace.mockReset();
        mockIsAuthenticated = false;
        mockPathname = protectedPath;

        Object.defineProperty(window, 'location', {
          value: {
            pathname: protectedPath,
            href: `http://localhost${protectedPath}`,
          },
          writable: true,
          configurable: true,
        });

        const { unmount } = render(
          React.createElement(
            AuthGuard,
            null,
            React.createElement('div', null, 'Protected Content'),
          ),
        );

        await waitFor(() => {
          expect(mockReplace).toHaveBeenCalledWith('/login');
        });

        unmount();
      }),
      { numRuns: 50 },
    );
  });

  it('remembers the attempted path so login can return the user there', async () => {
    const { AuthGuard } = await import('@/components/auth-guard');

    await fc.assert(
      fc.asyncProperty(protectedPathArb, async (protectedPath) => {
        mockReplace.mockReset();
        sessionStorage.clear();
        mockIsAuthenticated = false;
        mockPathname = protectedPath;

        Object.defineProperty(window, 'location', {
          value: {
            pathname: protectedPath,
            href: `http://localhost${protectedPath}`,
          },
          writable: true,
          configurable: true,
        });

        const { unmount } = render(
          React.createElement(
            AuthGuard,
            null,
            React.createElement('div', null, 'Protected Content'),
          ),
        );

        await waitFor(() => {
          expect(sessionStorage.getItem('redirect_after_login')).toBe(
            protectedPath,
          );
        });

        unmount();
      }),
      { numRuns: 50 },
    );
  });

  it('never renders protected content before the session is confirmed', async () => {
    const { AuthGuard } = await import('@/components/auth-guard');

    await fc.assert(
      fc.asyncProperty(protectedPathArb, async (protectedPath) => {
        mockIsAuthenticated = false;
        mockPathname = protectedPath;

        Object.defineProperty(window, 'location', {
          value: {
            pathname: protectedPath,
            href: `http://localhost${protectedPath}`,
          },
          writable: true,
          configurable: true,
        });

        const { queryByText, unmount } = render(
          React.createElement(
            AuthGuard,
            null,
            React.createElement('div', null, 'Protected Content'),
          ),
        );

        expect(queryByText('Protected Content')).toBeNull();

        unmount();
      }),
      { numRuns: 50 },
    );
  });
});
