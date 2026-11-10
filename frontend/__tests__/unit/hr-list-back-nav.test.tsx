import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Tester additions (job 004, round 1): AC4.1 "Back khôi phục" and hostile row
 * data. The URL is the only list state, so Back = the search params change
 * under a mounted page and the request must follow them.
 */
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

const A1 = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';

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

function ui() {
  return <CandidatesPage />;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (node: React.ReactNode) => (
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">{node}</I18nProvider>
    </QueryClientProvider>
  );
  const view = render(wrap(ui()));
  return { ...view, rerenderPage: () => view.rerender(wrap(ui())) };
}

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1', fetchOrgs: vi.fn().mockResolvedValue(undefined) });
  hrApi.listHrCandidates.mockImplementation(async (_org: string, q: { page?: number }) =>
    page([row()], 60, q.page ?? 1));
  hrApi.listCampaignGroups.mockResolvedValue(page([], 0));
});
afterEach(() => {
  vi.clearAllMocks();
  nav.state.search = '';
});

describe('HR list URL state — Back/forward', () => {
  it('AC4.1: Back from page 3 to page 2 re-requests page 2 with the same filters', async () => {
    nav.state.search = `campaign=${A1}&fit=strong&page=3`;
    const { rerenderPage } = renderPage();
    await waitFor(() => expect(hrApi.listHrCandidates).toHaveBeenLastCalledWith(
      'org-1', expect.objectContaining({ campaign_id: A1, fit: 'strong', page: 3 }),
    ));

    nav.state.search = `campaign=${A1}&fit=strong&page=2`;
    rerenderPage();
    await waitFor(() => expect(hrApi.listHrCandidates).toHaveBeenLastCalledWith(
      'org-1', expect.objectContaining({ campaign_id: A1, fit: 'strong', page: 2 }),
    ));
    expect(nav.router.push).not.toHaveBeenCalled();
  });

  it('AC4.1: Back to another campaign + search restores that request, not a merged one', async () => {
    nav.state.search = `campaign=${A1}&q=nguyen&page=2`;
    const { rerenderPage } = renderPage();
    await waitFor(() => expect(hrApi.listHrCandidates).toHaveBeenCalled());

    nav.state.search = `campaign=${OTHER}&stage=reported`;
    rerenderPage();
    await waitFor(() => expect(hrApi.listHrCandidates).toHaveBeenLastCalledWith('org-1', expect.objectContaining({
      campaign_id: OTHER, stage: 'reported', q: undefined, page: 1,
    })));
  });

  it('hostile URL values never reach the API: bad campaign id, huge pageSize, unknown sort/fit', async () => {
    nav.state.search = `campaign=${encodeURIComponent("1' OR '1'='1")}&pageSize=100000&sort=DROP&fit=bogus,strong&page=-4`;
    renderPage();
    // A non-UUID campaign falls back to the grouped view; no list request carries the raw value.
    await waitFor(() => expect(hrApi.listCampaignGroups).toHaveBeenCalled());
    for (const call of [...hrApi.listCampaignGroups.mock.calls, ...hrApi.listHrCandidates.mock.calls]) {
      const query = call[call.length - 1] as Record<string, unknown>;
      expect(JSON.stringify(query)).not.toContain("OR '1'");
      expect(query.sort).not.toBe('DROP');
      if (query.pageSize !== undefined) expect(Number(query.pageSize)).toBeLessThanOrEqual(100);
      if (query.page !== undefined) expect(Number(query.page)).toBeGreaterThanOrEqual(1);
      if (query.fit !== undefined) expect(query.fit).toBe('strong');
    }
  });
});

describe('HR list — hostile row data', () => {
  it('renders markup-looking and very long emoji names as plain text', async () => {
    const longName = `🙂 Nguyễn Văn ${'A'.repeat(200)}`;
    nav.state.search = `campaign=${A1}`;
    hrApi.listHrCandidates.mockResolvedValue(page([
      row({ full_name: '<img src=x onerror=alert(1)>', email: 'x@x.vn' }),
      row({ campaign_candidate_id: 'cc-2', candidate_id: 'cand-2', full_name: longName, email: 'y@x.vn' }),
    ]));
    const { container } = renderPage();
    await screen.findAllByText('<img src=x onerror=alert(1)>');
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(screen.getAllByText(longName).length).toBeGreaterThan(0);
  });
});
