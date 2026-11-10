import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockReplace = vi.fn();
let search = '';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn() }),
  usePathname: () => '/admin/analytics',
  useSearchParams: () => new URLSearchParams(search),
}));

let mockUser: { email: string; roles: string[] } | null = null;
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector?: (state: unknown) => unknown) => {
    const state = { isAuthenticated: !!mockUser, isLoading: false, user: mockUser };
    return selector ? selector(state) : state;
  },
}));

const getTrend = vi.fn();
vi.mock('@/features/admin/trends-api', () => ({
  getTrend: (metric: string, range: string) => getTrend(metric, range),
}));

import { I18nProvider } from '@/lib/i18n';
import AnalyticsPage from '@/app/(authenticated)/admin/analytics/page';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 600, height: 200, top: 0, left: 0, right: 600, bottom: 200, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
});

const DAYS = ['2026-11-06T00:00:00+07:00', '2026-11-07T00:00:00+07:00', '2026-11-08T00:00:00+07:00'];

/** AC3.7 fixture: 3 days, 10 / 0 / 5 completed, score 7.0 / null / 8.0. */
function fixture(metric: string, range: string) {
  if (metric === 'sessions') {
    return {
      metric, range, unit: 'day', timezone: 'Asia/Ho_Chi_Minh', series: ['created', 'completed', 'failed', 'completedOfCreated'],
      buckets: DAYS.map((t, i) => ({
        t, created: [20, 0, 10][i], completed: [10, 0, 5][i], failed: 0, completedOfCreated: [10, 0, 5][i],
      })),
    };
  }
  return {
    metric, range, unit: 'day', timezone: 'Asia/Ho_Chi_Minh', series: ['completed', 'avgDurationSec', 'avgScore'],
    buckets: DAYS.map((t, i) => ({
      t,
      completed: [10, 0, 5][i],
      avgDurationSec: [600, null, 300][i],
      avgScore: [7.0, null, 8.0][i],
    })),
  };
}

function renderAnalytics() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">
        <AnalyticsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('AnalyticsPage (real time series)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    search = '';
    mockUser = { email: 'admin@example.com', roles: ['admin'] };
    getTrend.mockImplementation(async (m: string, r: string) => fixture(m, r));
  });

  it('does not run its own role check or redirect', () => {
    mockUser = { email: 'user@example.com', roles: ['candidate'] };
    renderAnalytics();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('admin layout redirects non-admin users and hides the page', async () => {
    mockUser = { email: 'user@example.com', roles: ['recruiter'] };
    const { default: AdminLayout } = await import('@/app/(authenticated)/admin/layout');
    render(
      <I18nProvider>
        <AdminLayout>
          <p>secret</p>
        </AdminLayout>
      </I18nProvider>,
    );
    expect(mockReplace).toHaveBeenCalledWith('/jobs');
    expect(screen.queryByText('secret')).not.toBeInTheDocument();
  });

  it('weights the KPI averages by completed sessions (AC3.7)', async () => {
    const { container } = renderAnalytics();
    await waitFor(() => expect(screen.getByTestId('kpi-score')).toHaveTextContent('7,3 / 10'));
    expect(screen.getByTestId('kpi-total')).toHaveTextContent('30');
    expect(screen.getByTestId('kpi-completed')).toHaveTextContent('15');
    expect(screen.getByTestId('kpi-rate')).toHaveTextContent('50%');
    // (600*10 + 300*5) / 15 = 500 s
    expect(screen.getByTestId('kpi-duration')).toHaveTextContent('8 phút 20 giây');
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it('the score chart skips the day without a score (3 buckets, 2 dots)', async () => {
    const { container } = renderAnalytics();
    await waitFor(() => expect(container.querySelectorAll('[data-chart-state="ready"]').length).toBe(4));
    const frames = [...container.querySelectorAll('[data-chart-state="ready"]')];
    const scoreFrame = frames.find((f) => f.querySelector('h3')?.textContent === 'Điểm TB');
    expect(scoreFrame).toBeDefined();
    expect(scoreFrame!.querySelectorAll('.recharts-line-dot').length).toBe(2);
  });

  it('shows "-" instead of NaN when there are no sessions', async () => {
    getTrend.mockImplementation(async (m: string, r: string) => {
      const f = fixture(m, r);
      return {
        ...f,
        buckets: f.buckets.map((b) => ({ t: b.t, created: 0, completed: 0, failed: 0, completedOfCreated: 0, avgDurationSec: null, avgScore: null })),
      };
    });
    const { container } = renderAnalytics();
    await waitFor(() => expect(screen.getByTestId('kpi-total')).toHaveTextContent('0'));
    expect(screen.getByTestId('kpi-rate')).toHaveTextContent('-');
    expect(screen.getByTestId('kpi-score')).toHaveTextContent('-');
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it('?range=30d is used for the queries and survives reloads (AC3.8)', async () => {
    search = 'range=30d';
    renderAnalytics();
    await waitFor(() => expect(getTrend).toHaveBeenCalledWith('quality', '30d'));
    expect(getTrend).toHaveBeenCalledWith('sessions', '30d');
    screen.getByRole('button', { name: '7 ngày' }).click();
    expect(mockReplace).toHaveBeenCalledWith('/admin/analytics?range=7d', { scroll: false });
  });
});
