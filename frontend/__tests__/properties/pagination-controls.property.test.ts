import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { render } from '@testing-library/react';
import React from 'react';

/**
 * Property-based tests for pagination controls correctness.
 * Feature: full-frontend-platform
 *
 * Property 13: Pagination controls correctness
 * Validates: Requirements 10.5
 */

// Mock next/navigation
const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({
    push: mockPush,
    replace: vi.fn(),
  }),
}));

// Mock phosphor icons
vi.mock('@phosphor-icons/react', () => ({
  CaretLeft: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'caret-left', ...props }),
  CaretRight: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'caret-right', ...props }),
}));

// Mock i18n
vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({
    locale: 'en',
    t: (key: string) => {
      const translations: Record<string, string> = {
        'common.previous': 'Previous',
        'common.next': 'Next',
        'history.title': 'Interview History',
        'history.date': 'Date',
        'history.score': 'Score',
        'history.noSessions': 'No interview sessions yet',
      };
      return translations[key] ?? key;
    },
    setLocale: vi.fn(),
  }),
  I18nProvider: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
}));

// Mocked history store state
let mockSessions: unknown[] = [];
let mockPagination = { page: 1, pageSize: 10, total: 0, totalPages: 1 };
let mockIsLoading = false;
let mockError: string | null = null;
const mockFetchHistory = vi.fn();

vi.mock('@/stores/history-store', () => ({
  useHistoryStore: () => ({
    sessions: mockSessions,
    pagination: mockPagination,
    isLoading: mockIsLoading,
    error: mockError,
    fetchHistory: mockFetchHistory,
  }),
}));

describe('Property 13: Pagination controls correctness', () => {
  /**
   * Validates: Requirements 10.5
   *
   * For any pagination metadata with totalPages >= 1, page >= 1, page <= totalPages:
   * "previous" disabled on page 1, "next" disabled on last page, page numbers accurate.
   */

  beforeEach(() => {
    mockFetchHistory.mockReset();
    mockPush.mockReset();
    mockIsLoading = false;
    mockError = null;
  });

  it('"previous" button SHALL be disabled when page === 1', async () => {
    const DashboardPage = (await import('@/app/(authenticated)/dashboard/page')).default;

    // Generate totalPages >= 2 so pagination controls render
    const totalPagesArb = fc.integer({ min: 2, max: 50 });

    fc.assert(
      fc.property(totalPagesArb, (totalPages) => {
        mockSessions = [
          {
            id: 'sess-1',
            job_description_id: 'jd-1',
            cv_document_id: null,
            status: 'completed',
            started_at: '2024-01-15T10:00:00Z',
            completed_at: null,
            duration_seconds: 600,
            overall_score: 85,
            created_at: '2024-01-15T10:00:00Z',
          },
        ];
        mockPagination = { page: 1, pageSize: 10, total: totalPages * 10, totalPages };

        const { container, unmount } = render(React.createElement(DashboardPage));

        // Find the "Previous" button by aria-label
        const prevButton = container.querySelector(
          'button[aria-label="Previous"]',
        ) as HTMLButtonElement | null;

        expect(prevButton).not.toBeNull();
        expect(prevButton!.disabled).toBe(true);

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('"next" button SHALL be disabled when page === totalPages', async () => {
    const DashboardPage = (await import('@/app/(authenticated)/dashboard/page')).default;

    // Generate totalPages >= 2 and set page to last page
    const totalPagesArb = fc.integer({ min: 2, max: 50 });

    fc.assert(
      fc.property(totalPagesArb, (totalPages) => {
        mockSessions = [
          {
            id: 'sess-1',
            job_description_id: 'jd-1',
            cv_document_id: null,
            status: 'completed',
            started_at: '2024-01-15T10:00:00Z',
            completed_at: null,
            duration_seconds: 600,
            overall_score: 85,
            created_at: '2024-01-15T10:00:00Z',
          },
        ];
        mockPagination = { page: totalPages, pageSize: 10, total: totalPages * 10, totalPages };

        const { container, unmount } = render(React.createElement(DashboardPage));

        // Find the "Next" button by aria-label
        const nextButton = container.querySelector(
          'button[aria-label="Next"]',
        ) as HTMLButtonElement | null;

        expect(nextButton).not.toBeNull();
        expect(nextButton!.disabled).toBe(true);

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('"previous" SHALL NOT be disabled on pages > 1 and "next" SHALL NOT be disabled on pages < totalPages', async () => {
    const DashboardPage = (await import('@/app/(authenticated)/dashboard/page')).default;

    // Generate cases where page is strictly between 1 and totalPages
    const middlePageArb = fc
      .integer({ min: 3, max: 50 })
      .chain((totalPages) =>
        fc
          .integer({ min: 2, max: totalPages - 1 })
          .map((page) => ({ page, totalPages })),
      );

    fc.assert(
      fc.property(middlePageArb, ({ page, totalPages }) => {
        mockSessions = [
          {
            id: 'sess-1',
            job_description_id: 'jd-1',
            cv_document_id: null,
            status: 'completed',
            started_at: '2024-01-15T10:00:00Z',
            completed_at: null,
            duration_seconds: 600,
            overall_score: 85,
            created_at: '2024-01-15T10:00:00Z',
          },
        ];
        mockPagination = { page, pageSize: 10, total: totalPages * 10, totalPages };

        const { container, unmount } = render(React.createElement(DashboardPage));

        const prevButton = container.querySelector(
          'button[aria-label="Previous"]',
        ) as HTMLButtonElement | null;
        const nextButton = container.querySelector(
          'button[aria-label="Next"]',
        ) as HTMLButtonElement | null;

        expect(prevButton).not.toBeNull();
        expect(prevButton!.disabled).toBe(false);

        expect(nextButton).not.toBeNull();
        expect(nextButton!.disabled).toBe(false);

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('displayed page numbers SHALL accurately reflect the total pages', async () => {
    const DashboardPage = (await import('@/app/(authenticated)/dashboard/page')).default;

    // Generate small total pages (1-5) so all are displayed
    const paginationArb = fc
      .integer({ min: 2, max: 5 })
      .chain((totalPages) =>
        fc
          .integer({ min: 1, max: totalPages })
          .map((page) => ({ page, totalPages })),
      );

    fc.assert(
      fc.property(paginationArb, ({ page, totalPages }) => {
        mockSessions = [
          {
            id: 'sess-1',
            job_description_id: 'jd-1',
            cv_document_id: null,
            status: 'completed',
            started_at: '2024-01-15T10:00:00Z',
            completed_at: null,
            duration_seconds: 600,
            overall_score: 85,
            created_at: '2024-01-15T10:00:00Z',
          },
        ];
        mockPagination = { page, pageSize: 10, total: totalPages * 10, totalPages };

        const { container, unmount } = render(React.createElement(DashboardPage));

        // Find all page number buttons (they have aria-label="Page N")
        const pageButtons: HTMLButtonElement[] = [];
        for (let i = 1; i <= totalPages; i++) {
          const btn = container.querySelector(
            `button[aria-label="Page ${i}"]`,
          ) as HTMLButtonElement | null;
          if (btn) pageButtons.push(btn);
        }

        // For totalPages <= 5, all page numbers should be rendered
        expect(pageButtons.length).toBe(totalPages);

        // The current page button should have aria-current="page"
        const currentPageBtn = container.querySelector(
          `button[aria-label="Page ${page}"]`,
        );
        expect(currentPageBtn).not.toBeNull();
        expect(currentPageBtn!.getAttribute('aria-current')).toBe('page');

        unmount();
      }),
      { numRuns: 100 },
    );
  });
});
