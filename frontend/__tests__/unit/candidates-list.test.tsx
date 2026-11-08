import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({
  state: { search: '', pathname: '/candidates' },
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
import CandidatesPage from '@/app/(authenticated)/(hr)/candidates/page';
import { SEARCH_DEBOUNCE_MS } from '@/components/hr/list-toolbar';

const A1 = '11111111-2222-4333-8444-555555555555';

function row(overrides: Record<string, unknown> = {}) {
  return {
    campaign_candidate_id: 'cc-1', candidate_id: 'cand-1', full_name: 'Nguyễn Văn A', email: 'a@x.vn', phone: null,
    campaign_id: A1, campaign_title: 'Backend', campaign_status: 'published', campaign_expires_at: null,
    status: 'invited', cv_document_id: null, cv_filename: null, invite_id: 'inv-1', invite_token: 'tok',
    invite_status: 'PENDING', invite_state: 'pending', invite_expires_at: null, last_mail_status: null,
    last_mail_at: null, session_id: null, session_status: null, completed_at: null, fit_band: null,
    report_ready: false, hr_decision: null, created_at: '2026-11-01T00:00:00Z', ...overrides,
  };
}

function page<T>(items: T[], total = items.length, p = 1, size = 20) {
  return { items, total, page: p, pageSize: size, totalPages: Math.ceil(total / size) };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi"><CandidatesPage /></I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1', fetchOrgs: vi.fn().mockResolvedValue(undefined) });
  hrApi.listHrCandidates.mockResolvedValue(page([row()], 25, 2));
  hrApi.listCampaignGroups.mockResolvedValue(page([], 0));
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  nav.state.search = '';
});

describe('candidates list (server pages)', () => {
  it('AC4.1: a deep link maps straight to the /hr/candidates request', async () => {
    nav.state.search = `campaign=${A1}&fit=strong&page=2`;
    renderPage();
    await screen.findAllByText('Nguyễn Văn A');
    expect(hrApi.listHrCandidates).toHaveBeenCalledWith('org-1', {
      campaign_id: A1, q: undefined, stage: undefined, invite: undefined, mailed: undefined,
      fit: 'strong', sort: undefined, page: 2, pageSize: 20,
    });
    expect(hrApi.listCampaignGroups).not.toHaveBeenCalled();
  });

  it('AC4.6: fit shows a band label, never a raw score; null → not interviewed', async () => {
    nav.state.search = `campaign=${A1}`;
    hrApi.listHrCandidates.mockResolvedValue(page([
      row(),
      row({ campaign_candidate_id: 'cc-2', candidate_id: 'cand-2', full_name: 'Trần B', fit_band: 'strong' }),
    ]));
    renderPage();
    await screen.findAllByText('Trần B');
    const table = within(screen.getByRole('table'));
    expect(table.getByText('Rất phù hợp')).toBeInTheDocument();
    expect(table.getByText('Chưa phỏng vấn')).toBeInTheDocument();
    expect(table.queryByText(/\d\.\d/)).toBeNull();
  });

  it('AC4.2: changing a filter pushes page=1', async () => {
    nav.state.search = `campaign=${A1}&page=3`;
    renderPage();
    await screen.findAllByText('Nguyễn Văn A');
    fireEvent.click(screen.getByRole('button', { name: 'Phù hợp' }));
    expect(nav.router.push).toHaveBeenCalledWith(`/candidates?campaign=${A1}&page=1&fit=good`, { scroll: false });
  });

  it('AC4.3: fast typing sends one URL update after the debounce', async () => {
    nav.state.search = `campaign=${A1}`;
    renderPage();
    await screen.findAllByText('Nguyễn Văn A');
    vi.useFakeTimers();
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'ngu' } });
    act(() => { vi.advanceTimersByTime(100); });
    fireEvent.change(input, { target: { value: 'nguy' } });
    act(() => { vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS); });
    expect(nav.router.replace).toHaveBeenCalledTimes(1);
    expect(nav.router.replace).toHaveBeenCalledWith(`/candidates?campaign=${A1}&q=nguy&page=1`, { scroll: false });
  });

  it('defaults to the grouped view without a campaign', async () => {
    hrApi.listCampaignGroups.mockResolvedValue(page([
      { campaign_id: A1, title: 'Backend', status: 'published', expires_at: null, matching: 15, total: 400 },
    ], 1, 1, 10));
    hrApi.listHrCandidates.mockResolvedValue(page([row()], 15, 1, 10));
    renderPage();
    await screen.findByText('15 khớp / 400');
    expect(hrApi.listCampaignGroups).toHaveBeenCalledWith('org-1', 'candidates', expect.objectContaining({ page: 1, pageSize: 10 }));
    await waitFor(() => expect(hrApi.listHrCandidates).toHaveBeenCalledWith(
      'org-1', expect.objectContaining({ campaign_id: A1, page: 1, pageSize: 10 }),
    ));
  });

  it('B1: no filter and no group → the first-run empty state, no "Xoá lọc"', async () => {
    renderPage();
    await screen.findByText('Chưa có ứng viên. Thêm bên dưới hoặc import CV từ chiến dịch.');
    expect(screen.getByRole('link', { name: 'Chiến dịch' })).toHaveAttribute('href', '/jobs');
    expect(screen.queryByText('Không có kết quả với bộ lọc này')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xoá lọc' })).toBeNull();
  });

  it('B1: a real filter with no group → "Xoá lọc" removes every filter', async () => {
    nav.state.search = 'stage=reported&fit=strong&q=zzz&page=2';
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá lọc' }));
    const [href] = nav.router.push.mock.calls.at(-1) as [string];
    const next = new URLSearchParams(href.split('?')[1]);
    for (const key of ['stage', 'fit', 'q']) expect(next.has(key)).toBe(false);
    expect(next.get('page')).toBe('1');
  });

  it('B1: list view of a campaign with no candidate and no filter → first-run empty state', async () => {
    nav.state.search = `campaign=${A1}`;
    hrApi.listHrCandidates.mockResolvedValue(page([], 0));
    renderPage();
    await screen.findByText('Chưa có ứng viên. Thêm bên dưới hoặc import CV từ chiến dịch.');
    expect(screen.queryByRole('button', { name: 'Xoá lọc' })).toBeNull();
  });

  it('B2: no organization → "no org" empty state, no endless skeleton, no request', async () => {
    useOrgStore.setState({ currentOrgId: null });
    renderPage();
    await screen.findByText('Chưa có tổ chức. Tạo workspace từ trang Chiến dịch.');
    expect(document.querySelector('.animate-pulse')).toBeNull();
    expect(hrApi.listCampaignGroups).not.toHaveBeenCalled();
  });

  it('B2: no organization in list view → same empty state', async () => {
    useOrgStore.setState({ currentOrgId: null });
    nav.state.search = `campaign=${A1}`;
    renderPage();
    await screen.findByText('Chưa có tổ chức. Tạo workspace từ trang Chiến dịch.');
    expect(hrApi.listHrCandidates).not.toHaveBeenCalled();
  });

  it('changing the filter dims the previous rows with a loading sign until the new page arrives', async () => {
    nav.state.search = `campaign=${A1}`;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = () => (
      <QueryClientProvider client={client}>
        <I18nProvider forcedLocale="vi"><CandidatesPage /></I18nProvider>
      </QueryClientProvider>
    );
    const view = render(ui());
    await screen.findAllByText('Nguyễn Văn A');
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();

    let release: (value: unknown) => void = () => undefined;
    hrApi.listHrCandidates.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    // Back to a deep page of another filter: the previous page (2 pages) is the placeholder.
    nav.state.search = `campaign=${A1}&fit=strong&page=5`;
    view.rerender(ui());
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).not.toBeNull());
    expect(screen.getAllByText('Nguyễn Văn A').length).toBeGreaterThan(0);
    // The placeholder's totalPages must not clamp page 5 away.
    expect(nav.router.replace).not.toHaveBeenCalled();

    act(() => release(page([row({ full_name: 'Trần B' })], 200, 5)));
    await screen.findAllByText('Trần B');
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(nav.router.replace).not.toHaveBeenCalled();
  });

  it('a failed refresh keeps the rows and shows a small banner', async () => {
    nav.state.search = `campaign=${A1}`;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider forcedLocale="vi"><CandidatesPage /></I18nProvider>
      </QueryClientProvider>,
    );
    await screen.findAllByText('Nguyễn Văn A');
    hrApi.listHrCandidates.mockRejectedValue(new Error('Gateway Timeout'));
    await act(async () => { await client.refetchQueries(); });
    await screen.findByText('Không cập nhật được dữ liệu mới.');
    expect(screen.getAllByText('Nguyễn Văn A').length).toBeGreaterThan(0);
    expect(screen.queryByText('Gateway Timeout')).toBeNull();
  });

  function statefulRender() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = () => (
      <QueryClientProvider client={client}>
        <I18nProvider forcedLocale="vi"><CandidatesPage /></I18nProvider>
      </QueryClientProvider>
    );
    const view = render(ui());
    return { rerender: () => view.rerender(ui()) };
  }

  it('the new filter fails while the old rows are a placeholder → error frame, old rows gone', async () => {
    nav.state.search = `campaign=${A1}`;
    const view = statefulRender();
    await screen.findAllByText('Nguyễn Văn A');
    hrApi.listHrCandidates.mockRejectedValue(new Error('Gateway Timeout'));
    nav.state.search = `campaign=${A1}&fit=strong`;
    view.rerender();
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeInTheDocument();
    expect(screen.queryByText('Nguyễn Văn A')).toBeNull();
    expect(screen.queryByText('Không cập nhật được dữ liệu mới.')).toBeNull();
  });

  it('list view: an empty previous page is not judged with the new filters while the new page loads', async () => {
    nav.state.search = `campaign=${A1}`;
    hrApi.listHrCandidates.mockResolvedValue(page([], 0));
    const view = statefulRender();
    await screen.findByText('Chưa có ứng viên. Thêm bên dưới hoặc import CV từ chiến dịch.');
    let release: (value: unknown) => void = () => undefined;
    hrApi.listHrCandidates.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    nav.state.search = `campaign=${A1}&fit=strong`;
    view.rerender();
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Xoá lọc' })).toBeNull();
    expect(screen.queryByText('Không có kết quả với bộ lọc này')).toBeNull();
    act(() => release(page([], 0)));
    await screen.findByRole('button', { name: 'Xoá lọc' });
  });

  it('group view: zero groups of the old filter are not judged with the new filters while loading', async () => {
    const view = statefulRender();
    await screen.findByText('Chưa có ứng viên. Thêm bên dưới hoặc import CV từ chiến dịch.');
    let release: (value: unknown) => void = () => undefined;
    hrApi.listCampaignGroups.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    nav.state.search = 'stage=reported';
    view.rerender();
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Xoá lọc' })).toBeNull();
    act(() => release(page([], 0)));
    await screen.findByRole('button', { name: 'Xoá lọc' });
  });
});
