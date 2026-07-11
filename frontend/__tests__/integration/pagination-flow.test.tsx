import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';

/**
 * Integration test: Pagination flow on the dashboard.
 *
 * Validates:
 * - Load dashboard → initial page fetched
 * - Click Next → next page fetched and rendered
 * - Click Previous → previous page fetched
 * - Boundary states: Previous disabled on page 1, Next disabled on last page
 *
 * Requirements: 10.2-10.5
 */

// --- Navigation mocks ---
const mockPush = vi.fn();
const mockReplace = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
  }),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

// --- Phosphor icons mock ---
vi.mock('@phosphor-icons/react', () => ({
  CaretLeft: ({ children, ...props }: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-caret-left', ...props }, children as React.ReactNode),
  CaretRight: ({ children, ...props }: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-caret-right', ...props }, children as React.ReactNode),
  SpinnerGap: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-spinner', ...props }),
}));

// Mock fetch globally
const mockFetch = vi.fn();
(globalThis as unknown as { fetch: typeof fetch }).fetch = mockFetch;

import { I18nProvider } from '@/lib/i18n';
import { setToken, clearTokens } from '@/lib/api-client';
import { useHistoryStore } from '@/stores/history-store';
import DashboardPage from '@/app/(authenticated)/dashboard/page';

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>);
}

function createJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = btoa(JSON.stringify(payload));
  return `${header}.${body}.test-sig`;
}

function createSession(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    job_description_id: `jd-${id}`,
    cv_document_id: null,
    status: 'completed',
    started_at: '2024-01-15T10:00:00Z',
    completed_at: '2024-01-15T10:30:00Z',
    duration_seconds: 1800,
    overall_score: 75,
    created_at: '2024-01-15T10:00:00Z',
    ...overrides,
  };
}

function createPaginatedResponse(page: number, totalPages: number, itemCount = 3) {
  const items = Array.from({ length: itemCount }, (_, i) =>
    createSession(`session-p${page}-${i + 1}`)
  );

  return {
    items,
    total: totalPages * itemCount,
    page,
    pageSize: 10,
    totalPages,
  };
}

describe('Pagination Flow Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    sessionStorage.clear();
    localStorage.clear();
    clearTokens();

    // Set up auth token
    const token = createJwt({
      email: 'user@example.com',
      roles: ['candidate'],
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    setToken(token);

    // Reset history store
    useHistoryStore.setState({
      sessions: [],
      currentDetail: null,
      pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
      isLoading: false,
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  describe('Load dashboard → initial page fetched (Req 10.2)', () => {
    it('fetches page 1 on mount and renders sessions', async () => {
      const pageData = createPaginatedResponse(1, 3, 3);

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => pageData,
      });

      renderWithI18n(<DashboardPage />);

      // Should fetch history on mount
      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      // Verify the API call includes page=1&pageSize=10
      const fetchCall = mockFetch.mock.calls[0];
      expect(fetchCall[0]).toContain('/history?page=1&pageSize=10');

      // Sessions should be rendered
      await waitFor(() => {
        const store = useHistoryStore.getState();
        expect(store.sessions).toHaveLength(3);
        expect(store.pagination.page).toBe(1);
        expect(store.pagination.totalPages).toBe(3);
      });
    });

    it('displays loading skeleton while fetching', async () => {
      // Create a promise that we can resolve later
      let resolveResponse!: (value: unknown) => void;
      const pendingResponse = new Promise((resolve) => {
        resolveResponse = resolve;
      });

      mockFetch.mockReturnValueOnce(pendingResponse);

      renderWithI18n(<DashboardPage />);

      // Loading skeleton should be visible (rendered via aria-hidden div)
      const store = useHistoryStore.getState();
      expect(store.isLoading).toBe(true);

      // Resolve the request
      resolveResponse({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(1, 2, 2),
      });

      await waitFor(() => {
        expect(useHistoryStore.getState().isLoading).toBe(false);
      });
    });
  });

  describe('Click Next → next page fetched and rendered (Req 10.4)', () => {
    it('fetches page 2 when Next button is clicked', async () => {
      // Initial page load
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(1, 3, 3),
      });

      renderWithI18n(<DashboardPage />);

      // Wait for initial render
      await waitFor(() => {
        expect(useHistoryStore.getState().sessions).toHaveLength(3);
      });

      // Mock next page fetch
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(2, 3, 3),
      });

      // Click Next button
      const nextButton = screen.getByRole('button', { name: /next/i });
      fireEvent.click(nextButton);

      // Should fetch page 2
      await waitFor(() => {
        const secondCall = mockFetch.mock.calls[1];
        expect(secondCall[0]).toContain('/history?page=2&pageSize=10');
      });

      // Store should reflect page 2
      await waitFor(() => {
        const store = useHistoryStore.getState();
        expect(store.pagination.page).toBe(2);
      });
    });
  });

  describe('Click Previous → previous page fetched (Req 10.4)', () => {
    it('fetches previous page when Previous button is clicked', async () => {
      // Start on page 2 by setting up the store directly
      useHistoryStore.setState({
        sessions: Array.from({ length: 3 }, (_, i) =>
          createSession(`session-p2-${i}`)
        ),
        pagination: { page: 2, pageSize: 10, total: 9, totalPages: 3 },
        isLoading: false,
        error: null,
      });

      // Mock fetchHistory call on mount (page 1)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(1, 3, 3),
      });

      renderWithI18n(<DashboardPage />);

      // Wait for initial fetch to complete (DashboardPage always calls fetchHistory(1,10) on mount)
      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      // Now set state to page 2 and re-render to show page 2 pagination
      await act(async () => {
        useHistoryStore.setState({
          sessions: Array.from({ length: 3 }, (_, i) =>
            createSession(`session-p2-${i}`)
          ),
          pagination: { page: 2, pageSize: 10, total: 9, totalPages: 3 },
          isLoading: false,
          error: null,
        });
      });

      // Previous button should be enabled (we're on page 2)
      const prevButton = screen.getByRole('button', { name: /previous/i });
      expect(prevButton).not.toBeDisabled();

      // Mock the previous page fetch
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(1, 3, 3),
      });

      fireEvent.click(prevButton);

      // Should fetch page 1
      await waitFor(() => {
        const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
        expect(lastCall[0]).toContain('/history?page=1&pageSize=10');
      });
    });
  });

  describe('Boundary states: pagination controls (Req 10.5)', () => {
    it('Previous button is disabled on page 1', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(1, 3, 3),
      });

      renderWithI18n(<DashboardPage />);

      await waitFor(() => {
        expect(useHistoryStore.getState().sessions).toHaveLength(3);
      });

      const prevButton = screen.getByRole('button', { name: /previous/i });
      expect(prevButton).toBeDisabled();
    });

    it('Next button is disabled on last page', async () => {
      // Load directly on last page
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(3, 3, 3),
      });

      renderWithI18n(<DashboardPage />);

      // The component always loads page 1 on mount, so we need to set state to page 3
      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      // Set store to last page
      await act(async () => {
        useHistoryStore.setState({
          sessions: Array.from({ length: 3 }, (_, i) =>
            createSession(`session-p3-${i}`)
          ),
          pagination: { page: 3, pageSize: 10, total: 9, totalPages: 3 },
          isLoading: false,
          error: null,
        });
      });

      const nextButton = screen.getByRole('button', { name: /next/i });
      expect(nextButton).toBeDisabled();
    });

    it('both Previous and Next are hidden when totalPages <= 1', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(1, 1, 2),
      });

      renderWithI18n(<DashboardPage />);

      await waitFor(() => {
        expect(useHistoryStore.getState().sessions).toHaveLength(2);
      });

      // With only 1 page, pagination controls should not render
      expect(screen.queryByRole('button', { name: /previous/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /next/i })).not.toBeInTheDocument();
    });

    it('page numbers are displayed correctly', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => createPaginatedResponse(1, 3, 3),
      });

      renderWithI18n(<DashboardPage />);

      await waitFor(() => {
        expect(useHistoryStore.getState().sessions).toHaveLength(3);
      });

      // Should show page number buttons
      expect(screen.getByRole('button', { name: 'Page 1' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Page 2' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Page 3' })).toBeInTheDocument();

      // Page 1 should be marked as current
      const page1Button = screen.getByRole('button', { name: 'Page 1' });
      expect(page1Button).toHaveAttribute('aria-current', 'page');
    });
  });
});
