import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

// Mock next/navigation
const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// Mock history store state
let mockSessions: any[] = [];
let mockPagination = { page: 1, pageSize: 10, total: 0, totalPages: 0 };
let mockIsLoading = false;
let mockError: string | null = null;
const mockFetchHistory = vi.fn();

vi.mock('@/stores/history-store', () => ({
  useHistoryStore: () => ({
    get sessions() { return mockSessions; },
    get pagination() { return mockPagination; },
    get isLoading() { return mockIsLoading; },
    get error() { return mockError; },
    fetchHistory: mockFetchHistory,
  }),
}));

import { I18nProvider } from '@/lib/i18n';
import DashboardPage from '@/app/(authenticated)/dashboard/page';

function renderDashboard() {
  return render(
    <I18nProvider>
      <DashboardPage />
    </I18nProvider>
  );
}

describe('DashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessions = [];
    mockPagination = { page: 1, pageSize: 10, total: 0, totalPages: 0 };
    mockIsLoading = false;
    mockError = null;
  });

  afterEach(() => {
    cleanup();
  });

  it('renders page title', () => {
    renderDashboard();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Interview History');
  });

  it('calls fetchHistory on mount', () => {
    renderDashboard();
    expect(mockFetchHistory).toHaveBeenCalledWith(1, 10);
  });

  it('displays loading skeleton when isLoading is true', () => {
    mockIsLoading = true;
    renderDashboard();

    // Skeleton list should be present with aria-hidden
    const skeleton = screen.getByRole('list', { hidden: true });
    expect(skeleton).toBeInTheDocument();
    expect(skeleton).toHaveAttribute('aria-hidden', 'true');
  });

  it('displays empty state when no sessions and not loading', () => {
    mockSessions = [];
    mockIsLoading = false;
    renderDashboard();

    expect(screen.getByText('No interview sessions yet')).toBeInTheDocument();
  });

  it('renders session list with correct data', () => {
    mockSessions = [
      {
        id: 'session-1',
        job_description_id: 'jd-12345678-abcd',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-01-15T10:00:00Z',
        completed_at: '2024-01-15T10:30:00Z',
        duration_seconds: 1800,
        overall_score: 85,
        created_at: '2024-01-15T09:55:00Z',
      },
      {
        id: 'session-2',
        job_description_id: 'jd-87654321-efgh',
        cv_document_id: null,
        status: 'in_progress',
        started_at: '2024-01-16T14:00:00Z',
        completed_at: null,
        duration_seconds: null,
        overall_score: null,
        created_at: '2024-01-16T13:55:00Z',
      },
    ];
    mockPagination = { page: 1, pageSize: 10, total: 2, totalPages: 1 };

    renderDashboard();

    // Should render session entries as buttons
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThanOrEqual(2);

    // Check score display
    expect(screen.getByText(/Score:.*85%/)).toBeInTheDocument();
    expect(screen.getByText(/Score:.*—/)).toBeInTheDocument();

    // Check status badges
    expect(screen.getByText('completed')).toBeInTheDocument();
    expect(screen.getByText('in_progress')).toBeInTheDocument();
  });

  it('navigates to session detail on click', () => {
    mockSessions = [
      {
        id: 'session-abc',
        job_description_id: 'jd-12345678-abcd',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-01-15T10:00:00Z',
        completed_at: '2024-01-15T10:30:00Z',
        duration_seconds: 1800,
        overall_score: 90,
        created_at: '2024-01-15T09:55:00Z',
      },
    ];
    mockPagination = { page: 1, pageSize: 10, total: 1, totalPages: 1 };

    renderDashboard();

    const sessionButton = screen.getByRole('button', { name: /job jd-12345/i });
    fireEvent.click(sessionButton);

    expect(mockPush).toHaveBeenCalledWith('/dashboard/session-abc');
  });

  it('displays pagination controls when totalPages > 1', () => {
    mockSessions = [
      {
        id: 'session-1',
        job_description_id: 'jd-12345678',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-01-15T10:00:00Z',
        completed_at: '2024-01-15T10:30:00Z',
        duration_seconds: 1800,
        overall_score: 85,
        created_at: '2024-01-15T09:55:00Z',
      },
    ];
    mockPagination = { page: 1, pageSize: 10, total: 30, totalPages: 3 };

    renderDashboard();

    // Should have pagination nav
    const paginationNav = screen.getByRole('navigation', { name: /pagination/i });
    expect(paginationNav).toBeInTheDocument();

    // Previous button should be disabled on first page
    const prevButton = screen.getByRole('button', { name: /previous/i });
    expect(prevButton).toBeDisabled();

    // Next button should be enabled
    const nextButton = screen.getByRole('button', { name: /next/i });
    expect(nextButton).not.toBeDisabled();
  });

  it('previous button is disabled on page 1', () => {
    mockSessions = [
      {
        id: 'session-1',
        job_description_id: 'jd-12345678',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-01-15T10:00:00Z',
        completed_at: null,
        duration_seconds: null,
        overall_score: null,
        created_at: '2024-01-15T09:55:00Z',
      },
    ];
    mockPagination = { page: 1, pageSize: 10, total: 20, totalPages: 2 };

    renderDashboard();

    const prevButton = screen.getByRole('button', { name: /previous/i });
    expect(prevButton).toBeDisabled();
  });

  it('next button is disabled on last page', () => {
    mockSessions = [
      {
        id: 'session-1',
        job_description_id: 'jd-12345678',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-01-15T10:00:00Z',
        completed_at: null,
        duration_seconds: null,
        overall_score: null,
        created_at: '2024-01-15T09:55:00Z',
      },
    ];
    mockPagination = { page: 3, pageSize: 10, total: 30, totalPages: 3 };

    renderDashboard();

    const nextButton = screen.getByRole('button', { name: /next/i });
    expect(nextButton).toBeDisabled();
  });

  it('calls fetchHistory with next page when Next is clicked', () => {
    mockSessions = [
      {
        id: 'session-1',
        job_description_id: 'jd-12345678',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-01-15T10:00:00Z',
        completed_at: null,
        duration_seconds: null,
        overall_score: null,
        created_at: '2024-01-15T09:55:00Z',
      },
    ];
    mockPagination = { page: 1, pageSize: 10, total: 30, totalPages: 3 };

    renderDashboard();

    const nextButton = screen.getByRole('button', { name: /next/i });
    fireEvent.click(nextButton);

    expect(mockFetchHistory).toHaveBeenCalledWith(2, 10);
  });

  it('calls fetchHistory with previous page when Previous is clicked', () => {
    mockSessions = [
      {
        id: 'session-1',
        job_description_id: 'jd-12345678',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-01-15T10:00:00Z',
        completed_at: null,
        duration_seconds: null,
        overall_score: null,
        created_at: '2024-01-15T09:55:00Z',
      },
    ];
    mockPagination = { page: 2, pageSize: 10, total: 30, totalPages: 3 };

    renderDashboard();

    const prevButton = screen.getByRole('button', { name: /previous/i });
    fireEvent.click(prevButton);

    expect(mockFetchHistory).toHaveBeenCalledWith(1, 10);
  });

  it('displays error state when error is present', () => {
    mockError = 'Failed to fetch history';
    renderDashboard();

    expect(screen.getByRole('alert')).toHaveTextContent('Failed to fetch history');
  });

  it('does not show pagination when totalPages is 1', () => {
    mockSessions = [
      {
        id: 'session-1',
        job_description_id: 'jd-12345678',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-01-15T10:00:00Z',
        completed_at: null,
        duration_seconds: null,
        overall_score: null,
        created_at: '2024-01-15T09:55:00Z',
      },
    ];
    mockPagination = { page: 1, pageSize: 10, total: 5, totalPages: 1 };

    renderDashboard();

    expect(screen.queryByRole('navigation', { name: /pagination/i })).not.toBeInTheDocument();
  });
});
