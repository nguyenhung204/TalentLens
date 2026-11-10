import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({
  state: { search: '' },
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.state.search),
  useRouter: () => nav.router,
  usePathname: () => '/dashboard',
}));

// jsdom has no layout: give the charts a fixed size instead of measuring.
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) => (
      <div style={{ width: 800, height: 300 }}>
        {React.cloneElement(children as React.ReactElement<{ width: number; height: number }>, { width: 800, height: 300 })}
      </div>
    ),
  };
});

const hrApi = vi.hoisted(() => ({ getHrStats: vi.fn(), listHrCandidates: vi.fn(), listHrMail: vi.fn() }));
vi.mock('@/features/hr-views/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/hr-views/api')>()),
  ...hrApi,
}));
const mailApi = vi.hoisted(() => ({ listMail: vi.fn() }));
vi.mock('@/features/mail/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/mail/api')>()),
  ...mailApi,
}));
const campaignApi = vi.hoisted(() => ({ listCampaigns: vi.fn() }));
vi.mock('@/features/campaigns/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/campaigns/api')>()),
  ...campaignApi,
}));

import { I18nProvider } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import DashboardPage from '@/app/(authenticated)/(hr)/dashboard/page';
import { funnelSteps, funnelHref } from '@/features/dashboard/funnel-chart';
import { todoCards } from '@/features/dashboard/todo-cards';
import { daysLeft } from '@/features/dashboard/campaign-progress';
import { shortDay } from '@/features/dashboard/trend-chart';
import { compactNumber, estimateLabelWidth, truncateLabel } from '@/features/dashboard/chart-parts';
import { AXIS_WIDTH } from '@/features/dashboard/fit-distribution-chart';
import type { HrStats } from '@/features/hr-views/types';

const A1 = '11111111-2222-4333-8444-555555555555';

function trend(): HrStats['trend'] {
  return Array.from({ length: 14 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, completed: i === 13 ? 3 : 0 }));
}

function stats(overrides: Partial<HrStats> = {}): HrStats {
  return {
    generated_at: '2026-11-14T03:05:00Z',
    timezone: 'Asia/Ho_Chi_Minh',
    campaign_id: null,
    funnel: { candidates: 400, invited: 300, started: 130, interviewed: 100, reported: 80 },
    todo: {
      invites_expiring_48h: 15,
      mail_problems: 0,
      reports_undecided: 50,
      cv_import_attention: 7,
      cv_import_by_campaign: [{ campaign_id: A1, title: 'Backend', count: 7 }],
    },
    open_campaigns: 25,
    campaigns: [
      { campaign_id: A1, title: 'Backend', expires_at: '2026-11-20T03:05:00Z', candidates: 400, invited: 300, interviewed: 100, reported: 80, fit: { low: 25, partial: 25, good: 25, strong: 25 } },
      { campaign_id: 'c-2', title: 'Frontend', expires_at: null, candidates: 10, invited: 0, interviewed: 0, reported: 0, fit: { low: 0, partial: 0, good: 0, strong: 0 } },
    ],
    trend: trend(),
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi"><DashboardPage /></I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1', fetchOrgs: vi.fn().mockResolvedValue(undefined) } as never);
  hrApi.getHrStats.mockResolvedValue(stats());
  campaignApi.listCampaigns.mockResolvedValue({
    items: [{ id: A1, title: 'Backend', status: 'published' }], total: 1, page: 1, pageSize: 500, totalPages: 1,
  });
});
afterEach(() => {
  vi.clearAllMocks();
  nav.state.search = '';
});

describe('HR dashboard', () => {
  it('AC7.1: reads only /hr/stats (+ the campaign picker), no fan-out, no /mail', async () => {
    renderPage();
    // First test of the file pays recharts' cold import: give it more than the 1 s default.
    await screen.findByRole('heading', { name: 'Phễu ứng viên' }, { timeout: 10_000 });
    expect(hrApi.getHrStats).toHaveBeenCalledTimes(1);
    expect(hrApi.listHrCandidates).not.toHaveBeenCalled();
    expect(hrApi.listHrMail).not.toHaveBeenCalled();
    expect(mailApi.listMail).not.toHaveBeenCalled();
  });

  it('AC7.2: four to-do cards show stats.todo with deep links; zero has no link', async () => {
    renderPage();
    const section = await screen.findByRole('region', { name: 'Việc cần làm' });
    const card = (key: string) => section.querySelector(`[data-todo="${key}"]`) as HTMLElement;
    expect(within(card('invites')).getByText('15')).toBeInTheDocument();
    expect(within(card('invites')).getByRole('link', { name: 'Xem' })).toHaveAttribute('href', '/invitations?invite=expiring');
    expect(within(card('mail')).getByText('0')).toBeInTheDocument();
    expect(within(card('mail')).queryByRole('link')).toBeNull();
    expect(within(card('reports')).getByRole('link', { name: 'Xem' })).toHaveAttribute('href', '/reports?decision=none');
    expect(within(card('cv')).getByRole('link', { name: 'Backend' })).toHaveAttribute('href', `/jobs/${A1}/imports`);
  });

  it('AC7.2: card links keep the selected campaign', () => {
    const links = todoCards(stats().todo, A1).map((c) => c.href);
    expect(links).toEqual([
      `/invitations?invite=expiring&campaign=${A1}`,
      `/mail?status=problem&campaign=${A1}`,
      `/reports?decision=none&campaign=${A1}`,
      `/jobs/${A1}/imports`,
    ]);
    expect(todoCards({ ...stats().todo, cv_import_by_campaign: [] }, '')[3].href).toBeNull();
  });

  it('AC7.3: funnel has 5 steps with conversion %; a zero denominator gives 0%', () => {
    expect(funnelSteps(stats().funnel).map((s) => s.percent)).toEqual([null, 75, 43, 77, 80]);
    expect(funnelSteps({ candidates: 0, invited: 0, started: 0, interviewed: 0, reported: 0 }).map((s) => s.percent))
      .toEqual([null, 0, 0, 0, 0]);
    expect(funnelHref('candidates', '')).toBe('/candidates');
    expect(funnelHref('interviewed', A1)).toBe(`/candidates?campaign=${A1}&stage=interviewed`);
  });

  it('AC7.3: every chart has an aria-label and a table: 5 funnel rows, 14 days, 1 band row per open campaign', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Phễu ứng viên' });
    // The funnel is a group: its bars are links, which an img would hide.
    expect(screen.getByRole('group', { name: 'Phễu ứng viên' })).toBeInTheDocument();
    for (const name of ['Phỏng vấn xong 14 ngày', 'Độ phù hợp theo chiến dịch']) {
      expect(screen.getByRole('img', { name })).toBeInTheDocument();
    }
    const rows = (caption: string) =>
      within(screen.getByRole('table', { name: caption })).getAllByRole('row').length - 1;
    expect(rows('Phễu ứng viên')).toBe(5);
    expect(rows('Phỏng vấn xong 14 ngày')).toBe(14);
    expect(rows('Độ phù hợp theo chiến dịch')).toBe(2);
    expect(screen.getByText('Tổng 3')).toBeInTheDocument();
    expect(shortDay('2026-11-08')).toBe('08/11');
    expect(daysLeft('2026-11-20T03:05:00Z', '2026-11-14T03:05:00Z')).toBe(6);
    expect(daysLeft(null, '2026-11-14T03:05:00Z')).toBeNull();
  });

  it('AC7.4: ?campaign=A1 scopes the stats request; picking a campaign writes ?campaign=', async () => {
    nav.state.search = `campaign=${A1}`;
    renderPage();
    await screen.findByRole('heading', { name: 'Phễu ứng viên' });
    expect(hrApi.getHrStats).toHaveBeenCalledWith('org-1', expect.objectContaining({ campaign_id: A1 }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Chiến dịch' }), { target: { value: '' } });
    expect(nav.router.push).toHaveBeenCalledWith('/dashboard', { scroll: false });

    nav.state.search = '';
    nav.router.push.mockClear();
  });

  it('picking a campaign from "all" pushes ?campaign=<id>', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Phễu ứng viên' });
    await screen.findByRole('option', { name: 'Backend' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Chiến dịch' }), { target: { value: A1 } });
    expect(nav.router.push).toHaveBeenCalledWith(`/dashboard?campaign=${A1}`, { scroll: false });
  });

  it('an org without campaigns gets the create-campaign empty state', async () => {
    campaignApi.listCampaigns.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 500, totalPages: 0 });
    renderPage();
    expect(await screen.findByText('Chưa có chiến dịch')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Phễu ứng viên' })).toBeNull());
  });

  it('funnel bars are focusable links: Enter and Space open the candidate list', async () => {
    nav.state.search = `campaign=${A1}`;
    renderPage();
    const funnel = await screen.findByRole('group', { name: 'Phễu ứng viên' });
    const bars = within(funnel).getAllByRole('link');
    expect(bars).toHaveLength(5);
    expect(bars[3]).toHaveAttribute('tabindex', '0');
    expect(bars[3]).toHaveAccessibleName('Xem danh sách: Đã phỏng vấn (100 · 77%)');
    fireEvent.keyDown(bars[3], { key: 'Enter' });
    expect(nav.router.push).toHaveBeenLastCalledWith(`/candidates?campaign=${A1}&stage=interviewed`);
    fireEvent.keyDown(bars[0], { key: ' ' });
    expect(nav.router.push).toHaveBeenLastCalledWith(`/candidates?campaign=${A1}`);
  });

  it('big funnel numbers are shortened so the label fits', () => {
    expect(compactNumber(9999, 'vi')).toBe('9999');
    expect(compactNumber(123456, 'en')).toBe('123.5K');
  });

  it('B3: long campaign names are cut with "…" by grapheme; the full name stays in the tooltip/table', async () => {
    const spaced = 'Tuyển dụng Senior Backend Engineer (Golang) – Hà Nội 2026';
    const noSpace = 'A'.repeat(200);
    const emoji = `${'🙂'.repeat(30)}`;
    expect(truncateLabel('Backend')).toBe('Backend');
    expect(Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(truncateLabel(spaced)))).toHaveLength(24);
    expect(truncateLabel(noSpace)).toBe(`${'A'.repeat(23)}…`);
    expect(truncateLabel(emoji)).toBe(`${'🙂'.repeat(23)}…`);

    hrApi.getHrStats.mockResolvedValue(stats({
      campaigns: [{ ...stats().campaigns[0], title: noSpace }],
    }));
    renderPage();
    const chart = await screen.findByRole('img', { name: 'Độ phù hợp theo chiến dịch' });
    const tick = Array.from(chart.querySelectorAll('text')).find((node) => node.textContent?.includes('…'));
    expect(tick).toBeDefined();
    // Starts with the beginning of the name, left-aligned, full name in <title>.
    expect(tick?.getAttribute('text-anchor')).toBe('start');
    expect(tick?.querySelector('title')?.textContent).toBe(noSpace);
    // The visible text is the tick's own text node (textContent would add the <title>).
    const shown = Array.from(tick?.childNodes ?? []).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('');
    expect(shown).toMatch(/^A+…$/);
    expect(estimateLabelWidth(shown, 11)).toBeLessThanOrEqual(144);
    // Hard stop: the tick lives in its own clipped <svg> as wide as the axis minus padding.
    const clip = tick?.closest('svg');
    expect(clip?.getAttribute('overflow')).toBe('hidden');
    expect(clip?.getAttribute('width')).toBe(String(AXIS_WIDTH - 16));
    expect(within(screen.getByRole('table', { name: 'Độ phù hợp theo chiến dịch' })).getByText(noSpace)).toBeInTheDocument();
  });

  it('B2: no organization → "no org" empty state, no endless skeleton', async () => {
    useOrgStore.setState({ currentOrgId: null } as never);
    renderPage();
    await screen.findByText('Chưa có tổ chức. Tạo workspace từ trang Chiến dịch.');
    expect(screen.queryByRole('heading', { name: 'Phễu ứng viên' })).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(hrApi.getHrStats).not.toHaveBeenCalled();
  });

  it('a failed poll keeps the dashboard and shows a small banner', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider forcedLocale="vi"><DashboardPage /></I18nProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'Phễu ứng viên' });
    hrApi.getHrStats.mockRejectedValue(new Error('Bad Gateway'));
    await act(async () => { await client.refetchQueries({ queryKey: ['hr'] }); });
    await screen.findByText('Không cập nhật được dữ liệu mới.');
    expect(screen.getByRole('heading', { name: 'Phễu ứng viên' })).toBeInTheDocument();
    expect(screen.queryByText('Bad Gateway')).toBeNull();
  });
});
