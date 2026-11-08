import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({
  state: { search: '', pathname: '/reports' },
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.state.search),
  useRouter: () => nav.router,
  usePathname: () => nav.state.pathname,
}));

const hrApi = vi.hoisted(() => ({
  listHrCandidates: vi.fn(),
  listHrReports: vi.fn(),
  listHrMail: vi.fn(),
  listCampaignGroups: vi.fn(),
  getHrStats: vi.fn(),
}));
vi.mock('@/features/hr-views/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/hr-views/api')>()),
  ...hrApi,
}));
vi.mock('@/features/campaigns/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/campaigns/api')>()),
  listCampaigns: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 500, totalPages: 0 }),
}));

import { I18nProvider } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import ReportsPage from '@/app/(authenticated)/(hr)/reports/page';

const ids = ['a', 'b', 'c', 'd'].map((x) => `${x.repeat(8)}-2222-4333-8444-555555555555`);

function group(i: number) {
  return { campaign_id: ids[i], title: `Chiến dịch ${i + 1}`, status: 'published', expires_at: null, matching: 12, total: 80 };
}

function report(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 's-1', candidate_id: 'c-1', full_name: 'Lê C', email: 'c@x.vn', campaign_id: ids[0],
    campaign_title: 'Chiến dịch 1', campaign_status: 'published', completed_at: null, report_status: 'ready',
    pip_status: 'ready', pip_error: null, integrity_tag: 'GREEN', final_trust_score: 0.9, fit_band: 'good',
    hr_decision: null, needs_re_evaluation: false, ...overrides,
  };
}

const paged = <T,>(items: T[], total = items.length, size = 10) =>
  ({ items, total, page: 1, pageSize: size, totalPages: Math.ceil(total / size) });

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi"><ReportsPage /></I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1' });
  hrApi.listCampaignGroups.mockResolvedValue(paged([0, 1, 2, 3].map(group), 4));
  // pageSize 1 is the chip count (decision=none), the rest are table pages.
  hrApi.listHrReports.mockImplementation(async (_org: string, q: { pageSize?: number }) =>
    (q.pageSize === 1 ? paged([report()], 50, 1) : paged([report()], 12)));
});
afterEach(() => {
  vi.clearAllMocks();
  nav.state.search = '';
});

describe('reports list', () => {
  it('AC4.4: grouped by default; 3 groups open, 10 rows each with their own pager', async () => {
    renderPage();
    await screen.findByText('Chiến dịch 4');
    expect(screen.getAllByText('12 khớp / 80')).toHaveLength(4);
    const tablePages = () => hrApi.listHrReports.mock.calls.filter(([, q]) => q.pageSize === 10);
    await waitFor(() => expect(tablePages()).toHaveLength(3));
    for (const id of ids.slice(0, 3)) {
      expect(hrApi.listHrReports).toHaveBeenCalledWith('org-1', expect.objectContaining({ campaign_id: id, page: 1, pageSize: 10 }));
    }
    expect(hrApi.listHrReports).not.toHaveBeenCalledWith('org-1', expect.objectContaining({ campaign_id: ids[3] }));
    expect(hrApi.listCampaignGroups).toHaveBeenCalledWith('org-1', 'reports', expect.not.objectContaining({ campaign_id: expect.anything() }));
  });

  it('opening a closed group loads its rows', async () => {
    renderPage();
    const header = await screen.findByRole('button', { name: /Chiến dịch 4/ });
    fireEvent.click(header);
    await waitFor(() => expect(hrApi.listHrReports).toHaveBeenCalledWith('org-1', expect.objectContaining({ campaign_id: ids[3] })));
  });

  it('undecided chip shows the list total (pageSize 1), not /hr/stats, and filters with decision=none', async () => {
    renderPage();
    const chip = await screen.findByRole('button', { name: 'Chưa quyết định (50)' });
    expect(hrApi.listHrReports).toHaveBeenCalledWith('org-1', expect.objectContaining({ decision: 'none', page: 1, pageSize: 1 }));
    expect(hrApi.getHrStats).not.toHaveBeenCalled();
    fireEvent.click(chip);
    expect(nav.router.push).toHaveBeenCalledWith('/reports?decision=none&page=1', { scroll: false });
  });

  it('list view with a campaign shows a band, not a score, and drops the static count cards', async () => {
    nav.state.search = `campaign=${ids[0]}&decision=none`;
    renderPage();
    await screen.findAllByText('Lê C');
    expect(hrApi.listHrReports).toHaveBeenCalledWith('org-1', expect.objectContaining({ campaign_id: ids[0], decision: 'none', pageSize: 20 }));
    expect(within(screen.getByRole('table')).getByText('Phù hợp')).toBeInTheDocument();
    expect(hrApi.listHrReports).toHaveBeenCalledWith(
      'org-1', expect.objectContaining({ campaign_id: ids[0], decision: 'none', pageSize: 1 }),
    );
    expect(hrApi.getHrStats).not.toHaveBeenCalled();
    expect(screen.queryByText('Đang xử lý')).toBeNull();
  });

  it('B1: org without any report → the reports empty state, no "Xoá lọc"', async () => {
    hrApi.listCampaignGroups.mockResolvedValue(paged([], 0));
    renderPage();
    await screen.findByText('Chưa có báo cáo');
    expect(screen.getByText('Báo cáo được tạo sau khi ứng viên hoàn thành buổi phỏng vấn.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xoá lọc' })).toBeNull();
  });

  it('B1: a red-flag filter with no group → "Xoá lọc" clears it', async () => {
    hrApi.listCampaignGroups.mockResolvedValue(paged([], 0));
    nav.state.search = 'tag=RED&reeval=true';
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá lọc' }));
    const [href] = nav.router.push.mock.calls.at(-1) as [string];
    expect(href).toBe('/reports?page=1');
  });

  it('B2: no organization → "no org" empty state instead of a skeleton', async () => {
    useOrgStore.setState({ currentOrgId: null });
    renderPage();
    await screen.findByText('Chưa có tổ chức. Tạo workspace từ trang Chiến dịch.');
    expect(hrApi.listCampaignGroups).not.toHaveBeenCalled();
  });
});
