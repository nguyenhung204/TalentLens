import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { render } from '@testing-library/react';
import React from 'react';

/**
 * Property-based tests for analytics rendering completeness.
 * Feature: full-frontend-platform
 *
 * Property 15: Analytics metrics display completeness
 * Validates: Requirements 12.3
 */

// Mock next/navigation
const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: vi.fn(),
  }),
  usePathname: () => '/admin/analytics',
}));

// Mock i18n - return the key so we can verify labels are present
vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({
    locale: 'en',
    t: (key: string) => {
      const translations: Record<string, string> = {
        'analytics.title': 'Analytics',
        'analytics.totalSessions': 'Total Sessions',
        'analytics.completedSessions': 'Completed Sessions',
        'analytics.avgScore': 'Average Score',
        'analytics.avgDuration': 'Average Duration',
        'analytics.periodStart': 'Start Date',
        'analytics.periodEnd': 'End Date',
        'analytics.granularity': 'Granularity',
      };
      return translations[key] ?? key;
    },
    setLocale: vi.fn(),
  }),
  I18nProvider: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
}));

// Mock auth store - admin user so analytics page renders
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({
    user: { email: 'admin@example.com', roles: ['admin'] },
    isAuthenticated: true,
  }),
}));

// Analytics store mock - controlled per test
let mockMetrics: Record<string, unknown> | null = null;
let mockIsLoading = false;
let mockError: string | null = null;
const mockFetchAnalytics = vi.fn();
const mockSetFilters = vi.fn();

vi.mock('@/stores/analytics-store', () => ({
  useAnalyticsStore: () => ({
    metrics: mockMetrics,
    isLoading: mockIsLoading,
    error: mockError,
    filters: { periodStart: '2024-01-01', periodEnd: '2024-01-31', granularity: 'daily' as const },
    fetchAnalytics: mockFetchAnalytics,
    setFilters: mockSetFilters,
  }),
}));

describe('Property 15: Analytics metrics display completeness', () => {
  /**
   * Validates: Requirements 12.3
   *
   * For any valid AnalyticsMetrics object, rendering the analytics dashboard
   * SHALL produce output containing the total sessions count, completed sessions
   * count, average score, and average duration.
   */

  beforeEach(() => {
    mockMetrics = null;
    mockIsLoading = false;
    mockError = null;
    mockReplace.mockReset();
    mockFetchAnalytics.mockReset();
    mockSetFilters.mockReset();
  });

  // Arbitrary for date strings in YYYY-MM-DD format
  const dateStringArb = fc.tuple(
    fc.integer({ min: 2020, max: 2030 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 28 }),
  ).map(([y, m, d]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);

  // Arbitrary for time series entries
  const timeSeriesEntryArb = fc.record({
    period: dateStringArb,
    sessions: fc.nat({ max: 10000 }),
    completedSessions: fc.nat({ max: 10000 }),
    averageScore: fc.float({ min: 0, max: 100, noNaN: true }),
  });

  // Arbitrary for valid AnalyticsMetrics objects
  const analyticsMetricsArb = fc.record({
    totalSessions: fc.nat({ max: 100000 }),
    completedSessions: fc.nat({ max: 100000 }),
    averageScore: fc.float({ min: 0, max: 100, noNaN: true }),
    averageDurationSeconds: fc.nat({ max: 36000 }),
    timeSeries: fc.array(timeSeriesEntryArb, { minLength: 0, maxLength: 5 }),
  });

  it('rendered output contains the total sessions count', async () => {
    const AnalyticsPage = (await import('@/app/(authenticated)/admin/analytics/page')).default;

    fc.assert(
      fc.property(analyticsMetricsArb, (metrics) => {
        mockMetrics = metrics;
        mockIsLoading = false;

        const { container, unmount } = render(React.createElement(AnalyticsPage));

        const text = container.textContent || '';
        expect(text).toContain(String(metrics.totalSessions));

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('rendered output contains the completed sessions count', async () => {
    const AnalyticsPage = (await import('@/app/(authenticated)/admin/analytics/page')).default;

    fc.assert(
      fc.property(analyticsMetricsArb, (metrics) => {
        mockMetrics = metrics;
        mockIsLoading = false;

        const { container, unmount } = render(React.createElement(AnalyticsPage));

        const text = container.textContent || '';
        expect(text).toContain(String(metrics.completedSessions));

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('rendered output contains the average score', async () => {
    const AnalyticsPage = (await import('@/app/(authenticated)/admin/analytics/page')).default;

    fc.assert(
      fc.property(analyticsMetricsArb, (metrics) => {
        mockMetrics = metrics;
        mockIsLoading = false;

        const { container, unmount } = render(React.createElement(AnalyticsPage));

        const text = container.textContent || '';
        // The page renders averageScore as averageScore.toFixed(1) + '%'
        const expectedScore = `${metrics.averageScore.toFixed(1)}%`;
        expect(text).toContain(expectedScore);

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('rendered output contains the average duration', async () => {
    const AnalyticsPage = (await import('@/app/(authenticated)/admin/analytics/page')).default;

    fc.assert(
      fc.property(analyticsMetricsArb, (metrics) => {
        mockMetrics = metrics;
        mockIsLoading = false;

        const { container, unmount } = render(React.createElement(AnalyticsPage));

        const text = container.textContent || '';
        // Duration formatted as "Xm Ys" by the formatDuration function in the page
        const mins = Math.floor(metrics.averageDurationSeconds / 60);
        const secs = Math.round(metrics.averageDurationSeconds % 60);
        const expectedDuration = `${mins}m ${secs}s`;
        expect(text).toContain(expectedDuration);

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('all four metrics are present simultaneously for any valid AnalyticsMetrics', async () => {
    const AnalyticsPage = (await import('@/app/(authenticated)/admin/analytics/page')).default;

    fc.assert(
      fc.property(analyticsMetricsArb, (metrics) => {
        mockMetrics = metrics;
        mockIsLoading = false;

        const { container, unmount } = render(React.createElement(AnalyticsPage));

        const text = container.textContent || '';

        // Total sessions
        expect(text).toContain(String(metrics.totalSessions));
        // Completed sessions
        expect(text).toContain(String(metrics.completedSessions));
        // Average score
        expect(text).toContain(`${metrics.averageScore.toFixed(1)}%`);
        // Average duration
        const mins = Math.floor(metrics.averageDurationSeconds / 60);
        const secs = Math.round(metrics.averageDurationSeconds % 60);
        expect(text).toContain(`${mins}m ${secs}s`);

        unmount();
      }),
      { numRuns: 100 },
    );
  });
});
