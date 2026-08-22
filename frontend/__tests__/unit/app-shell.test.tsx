import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

// --- Mocks ---

let mockPathname = '/dashboard';
const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush }),
}));

// Mock next/link to render a simple <a> tag
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

// Configurable auth store mock
let mockUser: { email: string; roles: string[] } | null = null;
const mockLogout = vi.fn();

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector?: (state: unknown) => unknown) => {
    const state = {
      isAuthenticated: !!mockUser,
      isLoading: false,
      user: mockUser,
      logout: mockLogout,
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
import { UserMenu } from '@/components/user-menu';
import { useUiStore } from '@/stores/ui-store';

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>);
}

describe('Sidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = '/dashboard';
    // Sidebar collapses to icon-only by default (persisted preference).
    // Expand it so nav labels are queryable by text in these assertions —
    // the collapsed state is covered separately by the responsive tests.
    useUiStore.getState().setSidebarExpanded(true);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the candidate home link for candidate users', () => {
    mockUser = { email: 'user@example.com', roles: ['candidate'] };
    renderWithI18n(<Sidebar />);

    expect(screen.getByText('Home')).toBeInTheDocument();
    expect(screen.queryByText('Campaigns')).not.toBeInTheDocument();
  });

  it('renders HR navigation links for recruiter users', () => {
    mockUser = { email: 'hr@example.com', roles: ['recruiter'] };
    renderWithI18n(<Sidebar />);

    expect(screen.getByText('Campaigns')).toBeInTheDocument();
    expect(screen.queryByText('Question Bank')).not.toBeInTheDocument();
    expect(screen.getByText('Candidates')).toBeInTheDocument();
    expect(screen.getByText('Organization')).toBeInTheDocument();
  });

  it('shows Question Bank for admin users', () => {
    mockUser = { email: 'admin@example.com', roles: ['admin', 'recruiter'] };
    renderWithI18n(<Sidebar />);

    expect(screen.getByText('Question Bank')).toBeInTheDocument();
  });

  it('shows Analytics link for admin users', () => {
    mockUser = { email: 'admin@example.com', roles: ['admin'] };
    renderWithI18n(<Sidebar />);

    expect(screen.getByText('Analytics')).toBeInTheDocument();
  });

  it('does NOT show Analytics link for non-admin users', () => {
    mockUser = { email: 'user@example.com', roles: ['candidate'] };
    renderWithI18n(<Sidebar />);

    expect(screen.queryByText('Analytics')).not.toBeInTheDocument();
  });

  it('highlights the active link based on current path', () => {
    mockPathname = '/question-bank';
    mockUser = { email: 'admin@example.com', roles: ['admin', 'recruiter'] };
    renderWithI18n(<Sidebar />);

    const questionBankLink = screen.getByText('Question Bank').closest('a');
    expect(questionBankLink).toHaveAttribute('aria-current', 'page');

    const campaignsLink = screen.getByText('Campaigns').closest('a');
    expect(campaignsLink).not.toHaveAttribute('aria-current');
  });
});

describe('MobileDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = '/dashboard';
    mockUser = { email: 'user@example.com', roles: ['candidate'] };
  });

  afterEach(() => {
    cleanup();
  });

  it('opens the mobile drawer when isOpen is true', () => {
    const onClose = vi.fn();
    renderWithI18n(<MobileDrawer isOpen={true} onClose={onClose} />);

    const drawer = screen.getByRole('dialog');
    expect(drawer).toBeInTheDocument();
    expect(drawer).toHaveClass('translate-x-0');
  });

  it('drawer is hidden (off-screen) when isOpen is false', () => {
    const onClose = vi.fn();
    renderWithI18n(<MobileDrawer isOpen={false} onClose={onClose} />);

    const drawer = screen.getByRole('dialog');
    expect(drawer).toHaveClass('-translate-x-full');
  });

  it('calls onClose when backdrop is clicked', () => {
    const onClose = vi.fn();
    renderWithI18n(<MobileDrawer isOpen={true} onClose={onClose} />);

    // The backdrop has aria-hidden="true" — find it by its class
    const backdrop = document.querySelector('[aria-hidden="true"]') as HTMLElement;
    fireEvent.click(backdrop);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose on Escape key press', () => {
    const onClose = vi.fn();
    renderWithI18n(<MobileDrawer isOpen={true} onClose={onClose} />);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Topbar with MobileDrawer integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = '/dashboard';
    mockUser = { email: 'user@example.com', roles: ['candidate'] };
  });

  afterEach(() => {
    cleanup();
  });

  it('hamburger button triggers onMenuToggle callback', () => {
    const onMenuToggle = vi.fn();
    renderWithI18n(<Topbar onMenuToggle={onMenuToggle} />);

    const hamburger = screen.getByLabelText('Open navigation menu');
    fireEvent.click(hamburger);

    expect(onMenuToggle).toHaveBeenCalledTimes(1);
  });
});

describe('UserMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser = { email: 'test@domain.com', roles: ['candidate'] };
  });

  afterEach(() => {
    cleanup();
  });

  it('displays the user email', () => {
    renderWithI18n(<UserMenu />);

    expect(screen.getByText('test@domain.com')).toBeInTheDocument();
  });

  it('calls store logout when logout button is clicked', () => {
    renderWithI18n(<UserMenu />);

    const logoutButton = screen.getByLabelText('Logout');
    fireEvent.click(logoutButton);

    expect(mockLogout).toHaveBeenCalledTimes(1);
  });
});
