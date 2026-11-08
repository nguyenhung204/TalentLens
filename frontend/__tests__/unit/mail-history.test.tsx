import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({
  state: { search: '', pathname: '/mail' },
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.state.search),
  useRouter: () => nav.router,
  usePathname: () => nav.state.pathname,
}));

const hrApi = vi.hoisted(() => ({
  listHrMail: vi.fn(),
  getMailDelivery: vi.fn(),
}));
vi.mock('@/features/hr-views/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/hr-views/api')>()),
  ...hrApi,
}));
const mailApi = vi.hoisted(() => ({ resendMail: vi.fn() }));
vi.mock('@/features/mail/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/mail/api')>()),
  ...mailApi,
}));
vi.mock('@/features/campaigns/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/campaigns/api')>()),
  listCampaigns: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 500, totalPages: 0 }),
}));
vi.mock('@/components/mail-preview', () => ({
  MailPreview: ({ body }: { body: string }) => <div data-testid="mail-preview">{body}</div>,
}));

import { I18nProvider } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { MailHistorySection, } from '@/features/mail/mail-history-section';
import { MAIL_HISTORY_REFRESH_MS } from '@/features/mail/use-mail-history';

const A1 = '11111111-2222-4333-8444-555555555555';

function delivery(overrides: Record<string, unknown> = {}) {
  return {
    id: 'd-1', organization_id: 'org-1', invite_id: 'i-1', campaign_id: A1, candidate_id: 'c-1',
    recipient: 'a@x.vn', sender: 'hr@x.vn', reply_to: null, subject: 'Mời phỏng vấn', provider: 'resend',
    provider_message_id: null, status: 'FAILED', attempts: 1, queued_at: '2026-11-08T01:00:00Z',
    processing_at: null, sent_at: null, delivered_at: null, failed_at: null, last_error: 'x',
    created_at: '2026-11-08T01:00:00Z', updated_at: '2026-11-08T01:00:00Z', candidate_name: 'Nguyễn Văn A',
    campaign_title: 'Backend', ...overrides,
  };
}

const paged = <T,>(items: T[]) => ({ items, total: items.length, page: 1, pageSize: 20, totalPages: 1 });

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi"><MailHistorySection /></I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1' });
  hrApi.listHrMail.mockResolvedValue(paged([
    delivery(),
    delivery({ id: 'd-2', status: 'SENT', candidate_name: 'Trần B', sent_at: '2026-11-08T02:00:00Z' }),
  ]));
});
afterEach(() => {
  vi.clearAllMocks();
  nav.state.search = '';
});

describe('mail history', () => {
  it('AC5.4: status=problem filters on the server for the current organization', async () => {
    nav.state.search = `status=problem&campaign=${A1}`;
    renderSection();
    await screen.findAllByText('Nguyễn Văn A');
    expect(hrApi.listHrMail).toHaveBeenCalledWith('org-1', { campaign_id: A1, q: undefined, status: 'problem', page: 1, pageSize: 20 });
    expect(MAIL_HISTORY_REFRESH_MS).toBe(10_000);
  });

  it('only failed/bounced rows get the "Gửi lại" primary; every row keeps the ⋯ slot', async () => {
    renderSection();
    await screen.findAllByText('Trần B');
    const cells = Array.from(screen.getByRole('table').querySelectorAll('[data-row-actions]')) as HTMLElement[];
    expect(cells).toHaveLength(2);
    expect(within(cells[0]).getByRole('button', { name: /Gửi lại/ })).toBeInTheDocument();
    expect(within(cells[1]).queryByRole('button', { name: /Gửi lại/ })).toBeNull();
    for (const cell of cells) expect(within(cell).getByRole('button', { name: 'Thao tác khác' })).toBeInTheDocument();
  });

  it('AC5.5: resend refreshes the table', async () => {
    mailApi.resendMail.mockResolvedValue(delivery({ id: 'd-3', status: 'QUEUED' }));
    renderSection();
    await screen.findAllByText('Trần B');
    const before = hrApi.listHrMail.mock.calls.length;
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: /Gửi lại/ }));
    await waitFor(() => expect(mailApi.resendMail).toHaveBeenCalledWith('d-1'));
    await waitFor(() => expect(hrApi.listHrMail.mock.calls.length).toBeGreaterThan(before));
  });

  it('preview loads the full delivery (list rows carry no body)', async () => {
    hrApi.getMailDelivery.mockResolvedValue({ ...delivery(), body: 'Nội dung thư', html_body: null });
    renderSection();
    await screen.findAllByText('Trần B');
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Nguyễn Văn A' }));
    expect(await screen.findByTestId('mail-preview')).toHaveTextContent('Nội dung thư');
    expect(hrApi.getMailDelivery).toHaveBeenCalledWith('d-1');
  });
});
