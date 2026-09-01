import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

// Mock next/navigation
const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

// Configurable auth store mock
let mockUser: { email: string; roles: string[] } | null = null;

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({
    isAuthenticated: !!mockUser,
    isLoading: false,
    user: mockUser,
  }),
}));

// Configurable analytics store mock
let mockMetrics: unknown = null;
let mockIsLoading = false;
let mockError: string | null = null;
let mockFilters = { periodStart: '2024-01-01', periodEnd: '2024-01-31', granularity: 'daily' as const };
const mockFetchAnalytics = vi.fn();
const mockSetFilters = vi.fn();

vi.mock('@/stores/analytics-store', () => ({
  useAnalyticsStore: () => ({
    get metrics() { return mockMetrics; },
    get isLoading() { return mockIsLoading; },
    get error() { return mockError; },
    get filters() { return mockFilters; },
    fetchAnalytics: mockFetchAnalytics,
    setFilters: mockSetFilters,
  }),
}));

import { I18nProvider } from '@/lib/i18n';
import AnalyticsPage from '@/app/(authenticated)/admin/analytics/page';

function renderAnalytics() {
  return render(
    <I18nProvider>
      <AnalyticsPage />
    </I18nProvider>
  );
}

describe('AnalyticsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser = { email: 'admin@example.com', roles: ['admin'] };
    mockMetrics = null;
    mockIsLoading = false;
    mockError = null;
    mockFilters = { periodStart: '2024-01-01', periodEnd: '2024-01-31', granularity: 'daily' };
  });

  afterEach(() => {
    cleanup();
  });

  // --- Role-based access control ---

  describe('role-based access control', () => {
    it('redirects non-admin users to home', () => {
      mockUser = { email: 'user@example.com', roles: ['candidate'] };
      renderAnalytics();

      expect(mockReplace).toHaveBeenCalledWith('/');
    });

    it('redirects users with no roles to home', () => {
      mockUser = { email: 'user@example.com', roles: [] };
      renderAnalytics();

      expect(mockReplace).toHaveBeenCalledWith('/');
    });

    it('redirects when user is null', () => {
      mockUser = null;
      renderAnalytics();

      expect(mockReplace).toHaveBeenCalledWith('/');
    });

    it('does not redirect admin users', () => {
      mockUser = { email: 'admin@example.com', roles: ['admin'] };
      renderAnalytics();

      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('renders nothing for non-admin before redirect completes', () => {
      mockUser = { email: 'user@example.com', roles: ['candidate'] };
      const { container } = renderAnalytics();

      // The page returns null when access is denied
      expect(container.innerHTML).toBe('');
    });
  });

  // --- Admin can view page ---

  describe('admin view', () => {
    it('renders the page title for admin users', () => {
      renderAnalytics();

      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Analytics');
    });

    it('calls fetchAnalytics on mount for admin users', () => {
      renderAnalytics();

      expect(mockFetchAnalytics).toHaveBeenCalled();
    });
  });

  // --- Metrics cards display ---

  describe('metrics cards', () => {
    it('displays all four metric cards with correct values', () => {
      mockMetrics = {
        totalSessions: 150,
        completedSessions: 120,
        averageScore: 78.5,
        averageDurationSeconds: 1830,
        timeSeries: [],
      };
      renderAnalytics();

      expect(screen.getByText('150')).toBeInTheDocument();
      expect(screen.getByText('120')).toBeInTheDocument();
      expect(screen.getByText('78.5%')).toBeInTheDocument();
      expect(screen.getByText('30m 30s')).toBeInTheDocument();

      // Check labels
      expect(screen.getByText('Total Sessions')).toBeInTheDocument();
      expect(screen.getByText('Completed Sessions')).toBeInTheDocument();
      expect(screen.getByText('Average Score')).toBeInTheDocument();
      expect(screen.getByText('Average Duration')).toBeInTheDocument();
    });

    it('formats duration correctly for values under a minute', () => {
      mockMetrics = {
        totalSessions: 5,
        completedSessions: 3,
        averageScore: 90.0,
        averageDurationSeconds: 45,
        timeSeries: [],
      };
      renderAnalytics();

      expect(screen.getByText('0m 45s')).toBeInTheDocument();
    });

    it('displays dash for null averageScore', () => {
      mockMetrics = {
        totalSessions: 10,
        completedSessions: 0,
        averageScore: null,
        averageDurationSeconds: 0,
        timeSeries: [],
      };
      renderAnalytics();

      // Empty-value placeholder uses a plain hyphen, not an em-dash
      // (Section 9.G / Pre-Flight zero-em-dash rule).
      expect(screen.getByText('-')).toBeInTheDocument();
    });
  });

  // --- Time-range filter controls ---

  describe('filter controls', () => {
    it('displays start date, end date, and granularity filter inputs', () => {
      renderAnalytics();

      expect(screen.getByLabelText('Start Date')).toBeInTheDocument();
      expect(screen.getByLabelText('End Date')).toBeInTheDocument();
      expect(screen.getByLabelText('Granularity')).toBeInTheDocument();
    });

    it('displays current filter values', () => {
      renderAnalytics();

      const startInput = screen.getByLabelText('Start Date') as HTMLInputElement;
      const endInput = screen.getByLabelText('End Date') as HTMLInputElement;
      const granularitySelect = screen.getByLabelText('Granularity') as HTMLSelectElement;

      expect(startInput.value).toBe('2024-01-01');
      expect(endInput.value).toBe('2024-01-31');
      expect(granularitySelect.value).toBe('daily');
    });

    it('calls setFilters when start date changes', () => {
      renderAnalytics();

      const startInput = screen.getByLabelText('Start Date');
      fireEvent.change(startInput, { target: { value: '2024-02-01' } });

      expect(mockSetFilters).toHaveBeenCalledWith({ periodStart: '2024-02-01' });
    });

    it('calls setFilters when end date changes', () => {
      renderAnalytics();

      const endInput = screen.getByLabelText('End Date');
      fireEvent.change(endInput, { target: { value: '2024-02-28' } });

      expect(mockSetFilters).toHaveBeenCalledWith({ periodEnd: '2024-02-28' });
    });

    it('calls setFilters when granularity changes', () => {
      renderAnalytics();

      const granularitySelect = screen.getByLabelText('Granularity');
      fireEvent.change(granularitySelect, { target: { value: 'weekly' } });

      expect(mockSetFilters).toHaveBeenCalledWith({ granularity: 'weekly' });
    });

    it('supports monthly granularity option', () => {
      renderAnalytics();

      const granularitySelect = screen.getByLabelText('Granularity');
      fireEvent.change(granularitySelect, { target: { value: 'monthly' } });

      expect(mockSetFilters).toHaveBeenCalledWith({ granularity: 'monthly' });
    });
  });

  // --- Loading skeletons ---

  describe('loading skeletons', () => {
    it('displays loading skeletons when isLoading is true', () => {
      mockIsLoading = true;
      renderAnalytics();

      // Each of the 4 metric cards renders two skeleton shapes (value + label)
      // via the shared Skeleton primitive, which pulses per-shape rather than
      // the whole card as one block.
      const skeletons = document.querySelectorAll('.animate-pulse');
      expect(skeletons.length).toBe(8);
    });

    it('does not display metrics cards while loading', () => {
      mockIsLoading = true;
      mockMetrics = {
        totalSessions: 100,
        completedSessions: 80,
        averageScore: 75.0,
        averageDurationSeconds: 1200,
        timeSeries: [],
      };
      renderAnalytics();

      // Even with metrics in state, the loading skeleton should be shown instead
      expect(screen.queryByText('100')).not.toBeInTheDocument();
      expect(screen.queryByText('Total Sessions')).not.toBeInTheDocument();
    });

    it('shows metrics cards after loading completes', () => {
      mockIsLoading = false;
      mockMetrics = {
        totalSessions: 42,
        completedSessions: 30,
        averageScore: 88.2,
        averageDurationSeconds: 900,
        timeSeries: [],
      };
      renderAnalytics();

      expect(screen.getByText('42')).toBeInTheDocument();
      expect(screen.getByText('30')).toBeInTheDocument();
      expect(screen.getByText('88.2%')).toBeInTheDocument();
      expect(screen.getByText('15m 0s')).toBeInTheDocument();
    });
  });

  // --- Error display ---

  describe('error handling', () => {
    it('displays error alert when error is present', () => {
      mockError = 'Failed to fetch analytics';
      renderAnalytics();

      expect(screen.getByRole('alert')).toHaveTextContent('Failed to fetch analytics');
    });
  });
});
