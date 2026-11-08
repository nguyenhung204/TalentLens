import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/lib/i18n';

const listProblemSessions = vi.fn();
vi.mock('@/features/admin/api', () => ({
  listProblemSessions: (q: unknown) => listProblemSessions(q),
  retrySessionStep: vi.fn(),
  reEvaluateSession: vi.fn(),
}));
vi.mock('@/features/admin/trends-api', () => ({
  getTrend: vi.fn(async () => ({ metric: 'sessions', range: '7d', unit: 'day', timezone: 'Asia/Ho_Chi_Minh', series: [], buckets: [] })),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/admin/monitor/sessions',
  useSearchParams: () => new URLSearchParams(),
}));

import SessionsPage from '@/app/(authenticated)/admin/monitor/sessions/page';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

function session(i: number) {
  return {
    sessionId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    status: 'evaluation_failed',
    candidateName: `Ứng viên ${i}`,
    campaignTitle: null,
    completedAt: null,
    createdAt: '2026-11-08T01:00:00.000Z',
    issues: ['evaluation_failed'],
    richMediaStatus: null,
    richMediaError: null,
    richMediaAttempts: null,
    evaluationStatus: 'failed',
    evaluationError: null,
  };
}

function page(n: number) {
  return {
    items: Array.from({ length: 20 }, (_, i) => session((n - 1) * 20 + i)),
    total: 230,
    page: n,
    pageSize: 20,
    totalPages: 12,
  };
}

describe('Sessions page: server-side paging (AC3.6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listProblemSessions.mockImplementation(async (q: { page: number }) => page(q.page));
  });

  it('asks for page 1 of 20, shows the server total, then requests page 2', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider forcedLocale="vi">
          <SessionsPage />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect((await screen.findAllByText('Ứng viên 0')).length).toBeGreaterThan(0);
    expect(listProblemSessions).toHaveBeenCalledWith({ status: undefined, page: 1, pageSize: 20 });
    expect(screen.getAllByText(/trên 230/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole('button', { name: /Tiếp/ })[0]);
    await waitFor(() =>
      expect(listProblemSessions).toHaveBeenLastCalledWith({ status: undefined, page: 2, pageSize: 20 }),
    );
    expect((await screen.findAllByText('Ứng viên 20')).length).toBeGreaterThan(0);
  });

  it('changing the status filter goes back to page 1 with the filter', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider forcedLocale="vi">
          <SessionsPage />
        </I18nProvider>
      </QueryClientProvider>,
    );
    await screen.findAllByText('Ứng viên 0');
    fireEvent.change(screen.getByLabelText(/trạng thái/i), { target: { value: 'media_failed' } });
    await waitFor(() =>
      expect(listProblemSessions).toHaveBeenLastCalledWith({ status: 'media_failed', page: 1, pageSize: 20 }),
    );
  });

  it('a list error never shows the "nothing to handle" empty message (error != empty)', async () => {
    listProblemSessions.mockRejectedValue(new Error('Internal server error'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider forcedLocale="vi">
          <SessionsPage />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Không có phiên nào cần xử lý 🎉')).toBeNull();
    expect(screen.queryByText('Internal server error')).toBeNull();
  });
});
