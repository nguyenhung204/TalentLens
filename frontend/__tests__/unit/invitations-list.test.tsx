import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({
  state: { search: '', pathname: '/invitations' },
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
const candidatesApi = vi.hoisted(() => ({
  generateCandidateInvite: vi.fn(),
  sendInvitationEmail: vi.fn(),
  revokeCandidateInvite: vi.fn(),
}));
vi.mock('@/features/candidates/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/candidates/api')>()),
  ...candidatesApi,
}));
const mailApi = vi.hoisted(() => ({ getCampaignMailSnapshot: vi.fn() }));
vi.mock('@/features/mail/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/mail/api')>()),
  ...mailApi,
}));

import { I18nProvider } from '@/lib/i18n';
import { ApiRequestError } from '@/lib/api-client';
import { useOrgStore } from '@/stores/org-store';
import InvitationsPage from '@/app/(authenticated)/(hr)/invitations/page';

const A1 = '11111111-2222-4333-8444-555555555555';

function row(overrides: Record<string, unknown> = {}) {
  return {
    campaign_candidate_id: 'cc-1', candidate_id: 'cand-1', full_name: 'Nguyễn Văn A', email: 'a@x.vn', phone: null,
    campaign_id: A1, campaign_title: 'Backend', campaign_status: 'published', campaign_expires_at: null,
    status: 'invited', cv_document_id: null, cv_filename: null, invite_id: null, invite_token: null,
    invite_status: null, invite_state: 'none', invite_expires_at: null, last_mail_status: null,
    last_mail_at: null, session_id: null, session_status: null, completed_at: null, fit_band: null,
    report_ready: false, hr_decision: null, created_at: '2026-11-01T00:00:00Z', ...overrides,
  };
}

const ROWS = [
  row(),
  row({ campaign_candidate_id: 'cc-2', candidate_id: 'cand-2', full_name: 'Trần B', invite_id: 'inv-2', invite_token: 't2', invite_state: 'pending', last_mail_status: 'SENT' }),
  row({ campaign_candidate_id: 'cc-3', candidate_id: 'cand-3', full_name: 'Lê C', invite_id: 'inv-3', invite_token: 't3', invite_state: 'in_progress' }),
];

const paged = <T,>(items: T[], total = items.length) =>
  ({ items, total, page: 1, pageSize: 20, totalPages: Math.ceil(total / 20) });

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi"><InvitationsPage /></I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1', fetchOrgs: vi.fn().mockResolvedValue(undefined) });
  // pageSize 1 is the "Sắp hết hạn (N)" chip count, the rest are table pages.
  hrApi.listHrCandidates.mockImplementation(async (_org: string, q: { pageSize?: number }) =>
    (q.pageSize === 1 ? paged([ROWS[0]], 15) : paged(ROWS)));
  hrApi.listCampaignGroups.mockResolvedValue(paged([]));
});
afterEach(() => {
  vi.clearAllMocks();
  nav.state.search = '';
});

describe('invitations list', () => {
  it('AC5.3: invite=expiring + campaign filters the server list; the chip shows the list total', async () => {
    nav.state.search = `invite=expiring&campaign=${A1}`;
    renderPage();
    await screen.findAllByText('Trần B');
    expect(hrApi.listHrCandidates).toHaveBeenCalledWith('org-1', expect.objectContaining({ campaign_id: A1, invite: 'expiring' }));
    expect(hrApi.listHrCandidates).toHaveBeenCalledWith(
      'org-1', expect.objectContaining({ campaign_id: A1, invite: 'expiring', page: 1, pageSize: 1 }),
    );
    expect(hrApi.getHrStats).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Sắp hết hạn (15)', pressed: true })).toBeInTheDocument();
  });

  it('AC5.1: each row has at most one visible button and a ⋯ slot', async () => {
    nav.state.search = `campaign=${A1}`;
    renderPage();
    await screen.findAllByText('Trần B');
    const table = screen.getByRole('table');
    const cells = table.querySelectorAll('[data-row-actions]');
    expect(cells).toHaveLength(3);
    const [none, pending, inProgress] = Array.from(cells) as HTMLElement[];
    expect(within(none).getByRole('button', { name: 'Tạo link & gửi mail' })).toBeInTheDocument();
    expect(within(none).queryByRole('button', { name: 'Thao tác khác' })).toBeNull();
    expect(none.querySelector('[data-row-menu]')).not.toBeNull();
    expect(within(pending).getByRole('button', { name: 'Gửi lại' })).toBeInTheDocument();
    expect(within(pending).getByRole('button', { name: 'Thao tác khác' })).toBeInTheDocument();
    expect(within(inProgress).getByText('Đang phỏng vấn')).toBeInTheDocument();
    for (const cell of cells) {
      const visible = within(cell as HTMLElement).queryAllByRole('button').filter((b) => b.getAttribute('aria-label') !== 'Thao tác khác');
      expect(visible.length).toBeLessThanOrEqual(1);
    }
  });

  it('AC5.5: create & send refreshes the list without a reload', async () => {
    nav.state.search = `campaign=${A1}`;
    candidatesApi.generateCandidateInvite.mockResolvedValue({ candidateId: 'cand-1', inviteId: 'inv-new', inviteUrl: 'x' });
    mailApi.getCampaignMailSnapshot.mockResolvedValue({ content_snapshot: { subject: 'S', body: 'B' } });
    candidatesApi.sendInvitationEmail.mockResolvedValue({});
    renderPage();
    await screen.findAllByText('Trần B');
    const calls = hrApi.listHrCandidates.mock.calls.length;
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Tạo link & gửi mail' }));
    await waitFor(() => expect(candidatesApi.sendInvitationEmail).toHaveBeenCalledWith('inv-new', { subject: 'S', body: 'B' }));
    await waitFor(() => expect(hrApi.listHrCandidates.mock.calls.length).toBeGreaterThan(calls));
  });

  it('defaults to the grouped view without a campaign (B1: empty org → first-run state)', async () => {
    renderPage();
    await screen.findByText('Chưa có lời mời');
    expect(screen.getByText('Tạo link phỏng vấn từ hồ sơ ứng viên khi vị trí đã sẵn sàng.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xoá lọc' })).toBeNull();
    expect(hrApi.listCampaignGroups).toHaveBeenCalledWith('org-1', 'candidates', expect.objectContaining({ pageSize: 10 }));
  });

  it('B1: an invite filter with no group → "Không có kết quả" + a working "Xoá lọc"', async () => {
    nav.state.search = 'invite=revoked';
    renderPage();
    await screen.findByText('Không có kết quả với bộ lọc này');
    fireEvent.click(screen.getByRole('button', { name: 'Xoá lọc' }));
    expect(nav.router.push).toHaveBeenLastCalledWith('/invitations?page=1', { scroll: false });
  });

  it('"Gửi lại" on an invitation that was already mailed asks before sending', async () => {
    nav.state.search = `campaign=${A1}`;
    mailApi.getCampaignMailSnapshot.mockResolvedValue({ content_snapshot: { subject: 'S', body: 'B' } });
    candidatesApi.sendInvitationEmail.mockResolvedValue({});
    const answers: boolean[] = [false, true];
    const onConfirm = (event: Event) => {
      const detail = (event as CustomEvent<{ title: string; resolve: (ok: boolean) => void }>).detail;
      expect(detail.title).toBe('Gửi lại lời mời cho Trần B?');
      detail.resolve(answers.shift() ?? false);
    };
    window.addEventListener('interview:confirm', onConfirm);
    try {
      renderPage();
      await screen.findAllByText('Trần B');
      const resend = within(screen.getByRole('table')).getByRole('button', { name: 'Gửi lại' });
      fireEvent.click(resend);
      await waitFor(() => expect(answers).toHaveLength(1));
      expect(candidatesApi.sendInvitationEmail).not.toHaveBeenCalled();
      fireEvent.click(resend);
      await waitFor(() => expect(candidatesApi.sendInvitationEmail).toHaveBeenCalledWith('inv-2', { subject: 'S', body: 'B' }));
    } finally {
      window.removeEventListener('interview:confirm', onConfirm);
    }
  });

  it('B2: no organization → "no org" empty state', async () => {
    useOrgStore.setState({ currentOrgId: null });
    renderPage();
    await screen.findByText('Chưa có tổ chức. Tạo workspace từ trang Chiến dịch.');
    expect(hrApi.listHrCandidates).not.toHaveBeenCalled();
  });

  it('"Sao chép link" that the browser refuses says so', async () => {
    nav.state.search = `campaign=${A1}`;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    const toasts: string[] = [];
    const onToast = (event: Event) => toasts.push(String((event as CustomEvent<{ message: unknown }>).detail.message));
    window.addEventListener('interview:toast', onToast);
    try {
      renderPage();
      await screen.findAllByText('Trần B');
      const pending = screen.getByRole('table').querySelectorAll('[data-row-actions]')[1] as HTMLElement;
      fireEvent.keyDown(within(pending).getByRole('button', { name: 'Thao tác khác' }), { key: 'Enter' });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Sao chép link mời' }));
      await waitFor(() => expect(toasts).toContain('Không sao chép được link'));
    } finally {
      window.removeEventListener('interview:toast', onToast);
    }
  });
  it('AC3.4: failed create / send / revoke toast an i18n sentence, never the server message', async () => {
    nav.state.search = `campaign=${A1}`;
    const boom = new ApiRequestError('Internal stack xyz', 500);
    candidatesApi.generateCandidateInvite.mockRejectedValue(boom);
    mailApi.getCampaignMailSnapshot.mockResolvedValue({ content_snapshot: { subject: 'S', body: 'B' } });
    candidatesApi.sendInvitationEmail.mockRejectedValue(boom);
    candidatesApi.revokeCandidateInvite.mockRejectedValue(boom);
    const toasts: string[] = [];
    const onToast = (event: Event) => toasts.push(String((event as CustomEvent<{ message: unknown }>).detail.message));
    const onConfirm = (event: Event) => (event as CustomEvent<{ resolve: (ok: boolean) => void }>).detail.resolve(true);
    window.addEventListener('interview:toast', onToast);
    window.addEventListener('interview:confirm', onConfirm);
    try {
      renderPage();
      await screen.findAllByText('Trần B');
      const [none, pending] = Array.from(screen.getByRole('table').querySelectorAll('[data-row-actions]')) as HTMLElement[];
      fireEvent.click(within(none).getByRole('button', { name: 'Tạo link & gửi mail' }));
      await waitFor(() => expect(toasts).toHaveLength(1));
      fireEvent.click(within(pending).getByRole('button', { name: 'Gửi lại' }));
      await waitFor(() => expect(toasts).toHaveLength(2));
      fireEvent.keyDown(within(pending).getByRole('button', { name: 'Thao tác khác' }), { key: 'Enter' });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Thu hồi' }));
      await waitFor(() => expect(toasts).toHaveLength(3));
      expect(toasts).toEqual(Array(3).fill('Máy chủ đang lỗi. Thử lại sau.'));
      expect(toasts.join(' ')).not.toContain('stack xyz');
    } finally {
      window.removeEventListener('interview:toast', onToast);
      window.removeEventListener('interview:confirm', onConfirm);
    }
  });

  it('AC3.7: ?highlight= tints the whole <tr> of that candidate, not just the first cell', async () => {
    nav.state.search = `campaign=${A1}&highlight=cand-2`;
    Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
    renderPage();
    await screen.findAllByText('Trần B');
    const rows = Array.from(screen.getByRole('table').querySelectorAll('tbody tr'));
    const target = rows.find((r) => r.textContent?.includes('Trần B')) as HTMLElement;
    const other = rows.find((r) => r.textContent?.includes('Lê C')) as HTMLElement;
    // R2 tester: the tint sits on the cells (a bg on <tr> is painted over by cell backgrounds), not on the row itself.
    expect(target.className).toContain('[&>td]:bg-accent/10');
    expect(target.className).not.toMatch(/(^|\s)bg-accent\/10/);
    expect(target.className).toContain('[&>td:first-child]:shadow-');
    expect(other.className).not.toContain('bg-accent/10');
    const firstCell = target.querySelector('td > div') as HTMLElement;
    expect(firstCell.id).toBe('invite-row-cand-2');
    expect(firstCell.className).not.toMatch(/border-l-4|bg-accent/);
  });
});
