import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/lib/i18n';
import { healthyStatus, postgresDownStatus } from './admin-ops-fixture';

const getOpsStatus = vi.fn();
const getTrend = vi.fn();
const listWorkers = vi.fn();

vi.mock('@/features/admin/api', () => ({ getOpsStatus: () => getOpsStatus() }));
vi.mock('@/features/admin/trends-api', () => ({
  getTrend: (metric: string, range: string) => getTrend(metric, range),
}));
vi.mock('@/features/admin/workers-api', () => ({ listWorkers: () => listWorkers() }));

const replace = vi.fn();
let search = '';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => '/admin/monitor',
  useSearchParams: () => new URLSearchParams(search),
}));

import OverviewPage from '@/app/(authenticated)/admin/monitor/page';
import InfrastructurePage from '@/app/(authenticated)/admin/monitor/infrastructure/page';
import { OPS_STATUS_KEY } from '@/hooks/admin/use-ops-status';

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

function trend(metric: string, range: string) {
  return {
    metric,
    range,
    unit: 'day',
    timezone: 'Asia/Ho_Chi_Minh',
    series: ['created'],
    buckets: Array.from({ length: 7 }, (_, i) => ({ t: `2026-11-0${i + 2}T00:00:00+07:00`, created: i, completed: 0, failed: 0, queued: i, sent: 0, delivered: 0, opened: i, resolved: 0 })),
  };
}

function setup(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const ui = (node: React.ReactNode) => (
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">{node}</I18nProvider>
    </QueryClientProvider>
  );
  return { client, ui };
}

describe('Monitoring overview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    search = '';
    listWorkers.mockResolvedValue({ items: [] });
  });

  it('Postgres down: page renders, infra card errors, DB incident links to infrastructure, trends show retry (AC3.1)', async () => {
    getOpsStatus.mockResolvedValue(postgresDownStatus());
    getTrend.mockRejectedValue(new Error('503'));
    const { ui } = setup();
    const { container } = render(ui(<OverviewPage />));

    const infra = await screen.findByTestId('status-card-infra');
    expect(infra).toHaveAttribute('data-level', 'error');
    const incidents = screen.getByTestId('incidents-section');
    const link = within(incidents).getByRole('link', { name: /Cơ sở dữ liệu không phản hồi/ });
    expect(link).toHaveAttribute('href', '/admin/monitor/infrastructure');

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Thử lại' })).toHaveLength(4));
    expect(screen.getAllByText('Không tải được dữ liệu').length).toBeGreaterThanOrEqual(4);
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it('status API fails but trends load: banner shown, charts still render (AC3.2)', async () => {
    getOpsStatus.mockRejectedValue(new Error('500'));
    getTrend.mockImplementation(async (m: string, r: string) => trend(m, r));
    const { ui } = setup();
    const { container } = render(ui(<OverviewPage />));

    expect(await screen.findByText('Không tải được trạng thái hệ thống')).toBeInTheDocument();
    await waitFor(() => expect(container.querySelectorAll('[data-chart-state="ready"]')).toHaveLength(4));
    expect(screen.getByTestId('health-unavailable')).toBeInTheDocument();
  });

  it('reads the range from ?range= and asks the API for it (AC3.8)', async () => {
    search = 'range=30d';
    getOpsStatus.mockResolvedValue(healthyStatus());
    getTrend.mockImplementation(async (m: string, r: string) => trend(m, r));
    const { ui } = setup();
    render(ui(<OverviewPage />));
    await waitFor(() => expect(getTrend).toHaveBeenCalledWith('sessions', '30d'));
    expect(screen.getByRole('button', { name: '30 ngày' })).toHaveAttribute('aria-pressed', 'true');
    screen.getByRole('button', { name: '24 giờ' }).click();
    expect(replace).toHaveBeenCalledWith('/admin/monitor?range=24h', { scroll: false });
  });

  it('overview then infrastructure within 15 s makes one status request; no background polling (AC3.5)', async () => {
    getOpsStatus.mockResolvedValue(healthyStatus());
    getTrend.mockImplementation(async (m: string, r: string) => trend(m, r));
    const { client, ui } = setup();
    const first = render(ui(<OverviewPage />));
    await screen.findByTestId('status-card-infra');
    first.unmount();
    render(ui(<InfrastructurePage />));
    await screen.findByTestId('dep-postgres');
    expect(getOpsStatus).toHaveBeenCalledTimes(1);

    const query = client.getQueryCache().find({ queryKey: OPS_STATUS_KEY });
    const options = query?.options as { refetchIntervalInBackground?: boolean; refetchInterval?: number };
    expect(options.refetchIntervalInBackground).toBe(false);
    expect(options.refetchInterval).toBe(15_000);
  });

  it('a healthy system says "Không có sự cố"', async () => {
    getOpsStatus.mockResolvedValue(healthyStatus());
    getTrend.mockImplementation(async (m: string, r: string) => trend(m, r));
    const { ui } = setup();
    render(ui(<OverviewPage />));
    expect(await screen.findByText('Không có sự cố')).toBeInTheDocument();
  });
});
