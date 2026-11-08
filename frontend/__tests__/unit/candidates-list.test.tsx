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
    await screen.findByText('15/400');
    expect(hrApi.listCampaignGroups).toHaveBeenCalledWith('org-1', 'candidates', expect.objectContaining({ page: 1, pageSize: 10 }));
    await waitFor(() => expect(hrApi.listHrCandidates).toHaveBeenCalledWith(
      'org-1', expect.objectContaining({ campaign_id: A1, page: 1, pageSize: 10 }),
    ));
  });
});
