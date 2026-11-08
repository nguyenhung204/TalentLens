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
  hrApi.listHrCandidates.mockResolvedValue(paged(ROWS));
  hrApi.getHrStats.mockResolvedValue({ todo: { invites_expiring_48h: 15 } });
  hrApi.listCampaignGroups.mockResolvedValue(paged([]));
});
afterEach(() => {
  vi.clearAllMocks();
  nav.state.search = '';
});

describe('invitations list', () => {
  it('AC5.3: invite=expiring + campaign filters the server list; the chip shows the stats count', async () => {
    nav.state.search = `invite=expiring&campaign=${A1}`;
    renderPage();
    await screen.findAllByText('Trần B');
    expect(hrApi.listHrCandidates).toHaveBeenCalledWith('org-1', expect.objectContaining({ campaign_id: A1, invite: 'expiring' }));
    expect(hrApi.getHrStats).toHaveBeenCalledWith('org-1', expect.objectContaining({ campaign_id: A1 }));
    expect(screen.getByRole('button', { name: 'Sắp hết hạn (15)', pressed: true })).toBeInTheDocument();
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

  it('defaults to the grouped view without a campaign', async () => {
    renderPage();
    await screen.findByText('Không có kết quả với bộ lọc này');
    expect(hrApi.listCampaignGroups).toHaveBeenCalledWith('org-1', 'candidates', expect.objectContaining({ pageSize: 10 }));
  });
});
