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

vi.mock('@phosphor-icons/react', () => ({
  House: (props: Record<string, unknown>) => <span data-testid="icon-house" {...props} />,
  User: (props: Record<string, unknown>) => <span data-testid="icon-user" {...props} />,
  FileArrowUp: (props: Record<string, unknown>) => <span data-testid="icon-file" {...props} />,
  Briefcase: (props: Record<string, unknown>) => <span data-testid="icon-briefcase" {...props} />,
  Microphone: (props: Record<string, unknown>) => <span data-testid="icon-microphone" {...props} />,
  ChartBar: (props: Record<string, unknown>) => <span data-testid="icon-chart" {...props} />,
  List: (props: Record<string, unknown>) => <span data-testid="icon-list" {...props} />,
  X: (props: Record<string, unknown>) => <span data-testid="icon-x" {...props} />,
  SignOut: (props: Record<string, unknown>) => <span data-testid="icon-signout" {...props} />,
  Globe: (props: Record<string, unknown>) => <span data-testid="icon-globe" {...props} />,
  SpinnerGap: (props: Record<string, unknown>) => <span data-testid="icon-spinner" {...props} />,
}));

import { I18nProvider } from '@/lib/i18n';
import { Sidebar } from '@/components/sidebar';
import { Topbar } from '@/components/topbar';
import { MobileDrawer } from '@/components/mobile-drawer';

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

    it('sidebar has lg:w-60 class for desktop width', () => {
      renderWithI18n(<Sidebar />);

      const aside = screen.getByRole('complementary', { name: /main navigation/i });
      expect(aside).toHaveClass('lg:w-60');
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
    it('login form inputs have w-full class for full-width on mobile', async () => {
      // We need to import LoginPage dynamically since it uses different mocks
      const { default: LoginPage } = await import('@/app/(public)/login/page');
      renderWithI18n(<LoginPage />);

      const emailInput = screen.getByPlaceholderText('you@example.com');
      const passwordInput = screen.getByPlaceholderText('••••••••');

      expect(emailInput).toHaveClass('w-full');
      expect(passwordInput).toHaveClass('w-full');
    });

    it('login submit button has w-full class for full-width on mobile', async () => {
      const { default: LoginPage } = await import('@/app/(public)/login/page');
      renderWithI18n(<LoginPage />);

      const submitButton = screen.getByRole('button', { name: /sign in|log in|submit/i });
      expect(submitButton).toHaveClass('w-full');
    });

    it('register form inputs have w-full class for full-width on mobile', async () => {
      const { default: RegisterPage } = await import('@/app/(public)/register/page');
      renderWithI18n(<RegisterPage />);

      const emailInput = screen.getByPlaceholderText('you@example.com');
      const passwordInputs = screen.getAllByPlaceholderText('••••••••');

      expect(emailInput).toHaveClass('w-full');
      passwordInputs.forEach((input) => {
        expect(input).toHaveClass('w-full');
      });
    });
  });

  describe('Sidebar shows correct navigation links', () => {
    it('displays Dashboard, Profile, CV Upload, Job Descriptions, and Interview links', () => {
      renderWithI18n(<Sidebar />);

      expect(screen.getByText('Dashboard')).toBeInTheDocument();
      expect(screen.getByText('Profile')).toBeInTheDocument();
      expect(screen.getByText('CV Upload')).toBeInTheDocument();
      expect(screen.getByText('Job Descriptions')).toBeInTheDocument();
      expect(screen.getByText('Interview')).toBeInTheDocument();
    });

    it('sidebar links have correct hrefs', () => {
      renderWithI18n(<Sidebar />);

      expect(screen.getByText('Dashboard').closest('a')).toHaveAttribute('href', '/dashboard');
      expect(screen.getByText('Profile').closest('a')).toHaveAttribute('href', '/profile');
      expect(screen.getByText('CV Upload').closest('a')).toHaveAttribute('href', '/cv');
      expect(screen.getByText('Job Descriptions').closest('a')).toHaveAttribute('href', '/job-descriptions');
      expect(screen.getByText('Interview').closest('a')).toHaveAttribute('href', '/interview/setup');
    });
  });

  describe('Mobile drawer shows same navigation links when opened', () => {
    it('displays same nav links as sidebar when opened', () => {
      renderWithI18n(<MobileDrawer isOpen={true} onClose={vi.fn()} />);

      expect(screen.getByText('Dashboard')).toBeInTheDocument();
      expect(screen.getByText('Profile')).toBeInTheDocument();
      expect(screen.getByText('CV Upload')).toBeInTheDocument();
      expect(screen.getByText('Job Descriptions')).toBeInTheDocument();
      expect(screen.getByText('Interview')).toBeInTheDocument();
    });

    it('mobile drawer links have correct hrefs', () => {
      renderWithI18n(<MobileDrawer isOpen={true} onClose={vi.fn()} />);

      expect(screen.getByText('Dashboard').closest('a')).toHaveAttribute('href', '/dashboard');
      expect(screen.getByText('Profile').closest('a')).toHaveAttribute('href', '/profile');
      expect(screen.getByText('CV Upload').closest('a')).toHaveAttribute('href', '/cv');
      expect(screen.getByText('Job Descriptions').closest('a')).toHaveAttribute('href', '/job-descriptions');
      expect(screen.getByText('Interview').closest('a')).toHaveAttribute('href', '/interview/setup');
    });

    it('mobile drawer closes on link click', () => {
      const onClose = vi.fn();
      renderWithI18n(<MobileDrawer isOpen={true} onClose={onClose} />);

      fireEvent.click(screen.getByText('Profile'));
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
