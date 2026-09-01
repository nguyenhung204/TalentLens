import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

// --- Mocks ---

let mockPathname = '/dashboard';

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

let mockUser: { email: string; roles: string[] } | null = null;

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector?: (state: unknown) => unknown) => {
    const state = {
      isAuthenticated: !!mockUser,
      isLoading: false,
      user: mockUser,
      logout: vi.fn(),
    };
    if (typeof selector === 'function') {
      return selector(state);
    }
    return state;
  },
}));

// Icon mocking is handled globally in vitest.setup.ts (auto-derived from the
// @phosphor-icons/react package so it never goes stale). Do not add a local
// override here — it would shadow the global mock for every icon.

import { I18nProvider } from '@/lib/i18n';
import { Sidebar } from '@/components/sidebar';
import { Topbar } from '@/components/topbar';
import { MobileDrawer } from '@/components/mobile-drawer';
import { useUiStore } from '@/stores/ui-store';

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>);
}

describe('Responsive Behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = '/dashboard';
    mockUser = { email: 'user@example.com', roles: ['candidate'] };
  });

  afterEach(() => {
    cleanup();
  });

  describe('Sidebar hides on mobile viewport', () => {
    it('sidebar has hidden class for mobile and lg:flex for desktop', () => {
      renderWithI18n(<Sidebar />);

      const aside = screen.getByRole('complementary', { name: /main navigation/i });
      // Sidebar uses "hidden lg:flex" to hide on mobile and show on lg+
      expect(aside).toHaveClass('hidden');
      expect(aside).toHaveClass('lg:flex');
    });

    it('sidebar width is driven by inline style (collapsed/expanded), not a fixed lg: class', () => {
      // The sidebar animates its width via Motion (inline `style`) between a
      // collapsed (52px) and expanded (224px) state rather than a static
      // Tailwind width class, so desktop width is asserted via the style
      // attribute instead of a `lg:w-*` class.
      renderWithI18n(<Sidebar />);

      const aside = screen.getByRole('complementary', { name: /main navigation/i });
      expect(aside).toHaveStyle({ width: '52px' });

      useUiStore.getState().setSidebarExpanded(true);
      cleanup();
      renderWithI18n(<Sidebar />);
      const expandedAside = screen.getByRole('complementary', { name: /main navigation/i });
      expect(expandedAside).toHaveStyle({ width: '224px' });
    });
  });

  describe('Mobile drawer appears on small screens', () => {
    it('hamburger button in topbar has lg:hidden class (visible only on mobile)', () => {
      renderWithI18n(<Topbar onMenuToggle={vi.fn()} />);

      const hamburger = screen.getByLabelText('Open navigation menu');
      expect(hamburger).toHaveClass('lg:hidden');
    });

    it('mobile drawer shows when isOpen is true (translate-x-0)', () => {
      renderWithI18n(<MobileDrawer isOpen={true} onClose={vi.fn()} />);

      const drawer = screen.getByRole('dialog');
      expect(drawer).toHaveClass('translate-x-0');
      expect(drawer).not.toHaveClass('-translate-x-full');
    });

    it('mobile drawer is off-screen when isOpen is false (-translate-x-full)', () => {
      renderWithI18n(<MobileDrawer isOpen={false} onClose={vi.fn()} />);

      const drawer = screen.getByRole('dialog');
      expect(drawer).toHaveClass('-translate-x-full');
      expect(drawer).not.toHaveClass('translate-x-0');
    });

    it('mobile drawer has role=dialog and aria-modal for accessibility', () => {
      renderWithI18n(<MobileDrawer isOpen={true} onClose={vi.fn()} />);

      const drawer = screen.getByRole('dialog');
      expect(drawer).toHaveAttribute('aria-modal', 'true');
      expect(drawer).toHaveAttribute('aria-label', 'Navigation menu');
    });
  });

  describe('Form layout stacks vertically on mobile with full-width inputs', () => {
    it('login form inputs are full-width via the shared field-control class on mobile', async () => {
      // We need to import LoginPage dynamically since it uses different mocks.
      // Inputs use the shared `.field-control` token class (globals.css sets
      // width: 100%) instead of a literal Tailwind `w-full`, so both the
      // spacing token and the full-width behavior stay centralized.
      const { default: LoginPage } = await import('@/app/(public)/login/page');
      renderWithI18n(<LoginPage />);

      const emailInput = screen.getByPlaceholderText('you@company.com');
      const passwordInput = screen.getByPlaceholderText('••••••••');

      expect(emailInput).toHaveClass('field-control');
      expect(passwordInput).toHaveClass('field-control');
    });

    it('login submit button is full-width on mobile', async () => {
      const { default: LoginPage } = await import('@/app/(public)/login/page');
      renderWithI18n(<LoginPage />);

      const submitButton = screen.getByRole('button', { name: /sign in|log in|submit/i });
      expect(submitButton).toHaveClass('w-full');
    });

    it('register form inputs are full-width via the shared field-control class on mobile', async () => {
      const { default: RegisterPage } = await import('@/app/(public)/register/page');
      renderWithI18n(<RegisterPage />);

      const emailInput = screen.getByPlaceholderText('you@example.com');
      const passwordInput = screen.getByLabelText(/^password$/i);
      const confirmInput = screen.getByLabelText(/confirm password/i);

      expect(emailInput).toHaveClass('field-control');
      expect(passwordInput).toHaveClass('field-control');
      expect(confirmInput).toHaveClass('field-control');
    });
  });

  describe('Sidebar shows correct navigation links', () => {
    beforeEach(() => {
      // Sidebar collapses to icon-only by default (persisted preference).
      // Expand it so nav labels are queryable by text in these assertions.
      useUiStore.getState().setSidebarExpanded(true);
    });

    it('shows only the candidate home link for candidate users', () => {
      renderWithI18n(<Sidebar />);

      expect(screen.getByText('Home').closest('a')).toHaveAttribute('href', '/candidate');
      expect(screen.queryByText('Campaigns')).not.toBeInTheDocument();
    });

    it('shows HR links for recruiter users', () => {
      mockUser = { email: 'hr@example.com', roles: ['recruiter'] };
      renderWithI18n(<Sidebar />);

      expect(screen.getByText('Campaigns').closest('a')).toHaveAttribute('href', '/campaigns');
      expect(screen.queryByText('Question Bank')).not.toBeInTheDocument();
      expect(screen.getByText('Candidates').closest('a')).toHaveAttribute('href', '/candidates');
      expect(screen.getByText('Organization').closest('a')).toHaveAttribute('href', '/organization');
      expect(screen.queryByText('Home')).not.toBeInTheDocument();
    });

    it('shows Question Bank for admin users', () => {
      mockUser = { email: 'admin@example.com', roles: ['admin', 'recruiter'] };
      renderWithI18n(<Sidebar />);

      expect(screen.getByText('Question Bank').closest('a')).toHaveAttribute('href', '/question-bank');
    });
  });

  describe('Mobile drawer shows same navigation links when opened', () => {
    it('shows HR links for recruiter users', () => {
      mockUser = { email: 'hr@example.com', roles: ['recruiter'] };
      renderWithI18n(<MobileDrawer isOpen={true} onClose={vi.fn()} />);

      expect(screen.getByText('Campaigns').closest('a')).toHaveAttribute('href', '/campaigns');
      expect(screen.queryByText('Question Bank')).not.toBeInTheDocument();
      expect(screen.getByText('Candidates').closest('a')).toHaveAttribute('href', '/candidates');
      expect(screen.getByText('Organization').closest('a')).toHaveAttribute('href', '/organization');
    });

    it('mobile drawer closes on link click', () => {
      mockUser = { email: 'hr@example.com', roles: ['recruiter'] };
      const onClose = vi.fn();
      renderWithI18n(<MobileDrawer isOpen={true} onClose={onClose} />);

      fireEvent.click(screen.getByText('Campaigns'));
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
