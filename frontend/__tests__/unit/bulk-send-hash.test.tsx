import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// The 409 ("audience changed") path of the bulk drawer: lock, recount, notice.

const nav = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/mail',
}));

const bulkApi = vi.hoisted(() => ({ previewBulkAudience: vi.fn(), bulkSendByFilter: vi.fn() }));
vi.mock('@/features/mail/bulk/api', () => bulkApi);
vi.mock('@/features/mail/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/mail/api')>()),
  bulkSendMail: vi.fn(),
  getMailLibrary: vi.fn().mockResolvedValue({ custom_templates: [], system_templates: [] }),
}));
const A1 = '11111111-2222-4333-8444-555555555555';
vi.mock('@/features/campaigns/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/campaigns/api')>()),
  listCampaigns: vi.fn().mockResolvedValue({
    items: [{ id: '11111111-2222-4333-8444-555555555555', title: 'Backend', status: 'published' }],
    total: 1, page: 1, pageSize: 500, totalPages: 1,
  }),
}));
vi.mock('@/components/mail-preview', () => ({ MailPreview: () => <div data-testid="mail-preview" /> }));
vi.mock('@/components/mail-body-editor', () => ({ MailBodyEditor: () => <div data-testid="body-editor" /> }));
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));

import { I18nProvider } from '@/lib/i18n';
import { ApiRequestError } from '@/lib/api-client';
import { useOrgStore } from '@/stores/org-store';
import { BulkSendDrawer } from '@/components/mail/bulk-send-drawer';

const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

function audience(eligible: number, hash: string | null = H1) {
  return {
    campaign_id: A1,
    eligible,
    audience_hash: hash,
    max: 500,
    skipped: { no_invite: 0, not_pending: 0, expired: 0, revoked: 0, already_mailed: 0, missing_email: 0, campaign_closed: 0 },
    sample: [{ candidate_id: 'c-1', full_name: 'Nguyễn Văn A', email: 'a@x.vn', invite_id: 'i-1' }],
  };
}

function renderDrawer() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">
        <BulkSendDrawer open onClose={() => {}} onSuccess={() => {}} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

async function goToConfirm() {
  fireEvent.click(await screen.findByRole('button', { name: /Tiếp tục/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Xem trước lời mời/ }));
}

/** Confirm step with 100 people / hash H1, send, 409; the recount answers with `next`. */
async function hit409(next: () => Promise<unknown>) {
  bulkApi.bulkSendByFilter.mockRejectedValueOnce(new ApiRequestError('Audience changed', 409));
  renderDrawer();
  await screen.findByText('Sẽ gửi 100 người');
  await goToConfirm();
  bulkApi.previewBulkAudience.mockImplementation(next);
  fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ }));
  await waitFor(() => expect(bulkApi.bulkSendByFilter).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1' });
  nav.search = `campaign=${A1}`;
  bulkApi.previewBulkAudience.mockResolvedValue(audience(100));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('bulk-send drawer: audience hash', () => {
  it('AC3.1: by-filter sends expected_hash equal to the audience_hash on screen', async () => {
    bulkApi.bulkSendByFilter.mockResolvedValue({ total: 100, succeeded: 100, failed: 0, details: [], skipped_stale: 0 });
    renderDrawer();
    await screen.findByText('Sẽ gửi 100 người');
    await goToConfirm();
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ }));
    await waitFor(() => expect(bulkApi.bulkSendByFilter).toHaveBeenCalledTimes(1));
    expect(bulkApi.bulkSendByFilter.mock.calls[0][0]).toMatchObject({ expected_count: 100, expected_hash: H1 });
  });

  it('AC3.1: hand-picked mode does not send a hash', async () => {
    const hrApi = await import('@/features/hr-views/api');
    vi.spyOn(hrApi, 'listHrCandidates').mockResolvedValue({
      items: [{ campaign_candidate_id: 'cc-1', candidate_id: 'c-1', full_name: 'Ứng viên 1', email: 'u1@x.vn', invite_id: 'i-1', campaign_id: A1, invite_state: 'pending', fit_band: null }],
      total: 1, page: 1, pageSize: 10, totalPages: 1,
    } as never);
    const mailApi = await import('@/features/mail/api');
    const bulkSendMail = vi.spyOn(mailApi, 'bulkSendMail').mockResolvedValue({ total: 1, succeeded: 1, failed: 0, details: [] } as never);
    renderDrawer();
    await screen.findByText('Sẽ gửi 100 người');
    fireEvent.click(screen.getByRole('radio', { name: 'Chọn tay' }));
    const pick = await screen.findByRole('checkbox', { name: /Ứng viên 1/ });
    // AC3.8: the e-mail line has a title (it is truncated in a narrow drawer).
    expect(screen.getByText('u1@x.vn')).toHaveAttribute('title', 'u1@x.vn');
    fireEvent.click(pick);
    await goToConfirm();
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(1/ }));
    await waitFor(() => expect(bulkSendMail).toHaveBeenCalledTimes(1));
    expect(bulkApi.bulkSendByFilter).not.toHaveBeenCalled();
    expect(bulkSendMail.mock.calls[0][0]).not.toHaveProperty('expected_hash');
  });

  it('AC3.2: 409, same count but another hash -> "list changed" alert, no count line, send unlocks', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_900_000_000_000);
    await hit409(() => Promise.resolve(audience(100, H2)));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Danh sách người nhận đã thay đổi. Bấm Quay lại để xem lại người nhận, rồi gửi.');
    expect(screen.queryByText(/Số người đã đổi/)).toBeNull();
    expect(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ })).toBeEnabled();
  });

  it('AC3.2: 409, another count -> only the count line', async () => {
    await hit409(() => Promise.resolve(audience(101, H2)));
    expect(await screen.findByText('Số người đã đổi: 100 → 101')).toBeInTheDocument();
    expect(screen.queryByText(/Danh sách người nhận đã thay đổi/)).toBeNull();
    expect(screen.getByRole('button', { name: /Gửi hàng loạt \(101/ })).toBeEnabled();
  });

  it('AC3.2: 409, same count and hash after the recount -> no line, send unlocks', async () => {
    await hit409(() => Promise.resolve(audience(100, H1)));
    await waitFor(() => expect(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ })).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Số người đã đổi/)).toBeNull();
  });

  it('AC3.6: ?campaign= of a deleted campaign is selected as "Chiến dịch không còn tồn tại"', async () => {
    nav.search = 'campaign=99999999-2222-4333-8444-555555555555';
    renderDrawer();
    const select = await screen.findByRole('combobox', { name: 'Chiến dịch' });
    await waitFor(() => expect(screen.getByRole('option', { name: 'Chiến dịch không còn tồn tại' })).toBeInTheDocument());
    expect(select).toHaveValue('99999999-2222-4333-8444-555555555555');
    expect((screen.getByRole('option', { name: 'Chiến dịch không còn tồn tại' }) as HTMLOptionElement).selected).toBe(true);
  });
});
