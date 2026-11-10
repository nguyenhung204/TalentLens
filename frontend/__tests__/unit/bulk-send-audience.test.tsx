import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/mail',
}));

const bulkApi = vi.hoisted(() => ({ previewBulkAudience: vi.fn(), bulkSendByFilter: vi.fn() }));
vi.mock('@/features/mail/bulk/api', () => bulkApi);
const hrApi = vi.hoisted(() => ({ listHrCandidates: vi.fn() }));
vi.mock('@/features/hr-views/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/hr-views/api')>()),
  ...hrApi,
}));
const mailApi = vi.hoisted(() => ({
  bulkSendMail: vi.fn(),
  getMailLibrary: vi.fn().mockResolvedValue({ custom_templates: [], system_templates: [] }),
}));
vi.mock('@/features/mail/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/mail/api')>()),
  ...mailApi,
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
const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/components/toast-stack', () => toast);

import { I18nProvider } from '@/lib/i18n';
import { ApiRequestError } from '@/lib/api-client';
import { useOrgStore } from '@/stores/org-store';
import { BulkSendDrawer } from '@/components/mail/bulk-send-drawer';

function audience(eligible: number) {
  return {
    campaign_id: A1,
    eligible,
    max: 500,
    skipped: { no_invite: 100, not_pending: 130, expired: 20, revoked: 10, already_mailed: 40, missing_email: 0, campaign_closed: 0 },
    sample: [{ candidate_id: 'c-1', full_name: 'Nguyễn Văn A', email: 'a@x.vn', invite_id: 'i-1' }],
  };
}

function row(n: number) {
  return {
    campaign_candidate_id: `cc-${n}`, candidate_id: `c-${n}`, full_name: `Ứng viên ${n}`, email: `u${n}@x.vn`,
    invite_id: `i-${n}`, campaign_id: A1, invite_state: 'pending', fit_band: null,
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

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1' });
  nav.search = `campaign=${A1}`;
  bulkApi.previewBulkAudience.mockResolvedValue(audience(100));
});
afterEach(() => {
  vi.clearAllMocks();
});

describe('bulk-send drawer by campaign', () => {
  it('AC6.1: campaign from the URL + "Chưa nhận mail" shows the server count with skip reasons', async () => {
    renderDrawer();
    expect(await screen.findByText('Sẽ gửi 100 người')).toBeInTheDocument();
    expect(bulkApi.previewBulkAudience).toHaveBeenCalledWith({
      organization_id: 'org-1', campaign_id: A1, mailed: 'not_mailed', q: '',
    });
    expect(screen.getByText(/100 chưa có link/)).toBeInTheDocument();
    expect(screen.getByText(/40 đã nhận mail/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tạo link' })).toHaveAttribute(
      'href', `/invitations?campaign=${A1}&invite=none`,
    );
  });

  it('AC6.2: sending "all matching" posts expected_count; 409 reloads the count and stays on confirm', async () => {
    bulkApi.bulkSendByFilter.mockRejectedValueOnce(new ApiRequestError('Audience changed', 409));
    renderDrawer();
    await screen.findByText('Sẽ gửi 100 người');
    await goToConfirm();
    bulkApi.previewBulkAudience.mockResolvedValue(audience(101));
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ }));
    await waitFor(() => expect(bulkApi.bulkSendByFilter).toHaveBeenCalledTimes(1));
    expect(bulkApi.bulkSendByFilter.mock.calls[0][0]).toMatchObject({
      organization_id: 'org-1', campaign_id: A1, mailed: 'not_mailed', expected_count: 100,
    });
    expect(await screen.findByText('Gửi tới 101 người')).toBeInTheDocument();
    expect(screen.getByText('Số người đã đổi: 100 → 101')).toBeInTheDocument();
    expect(toast.showToast).toHaveBeenCalledWith(expect.stringMatching(/thay đổi/), 'warning');
    expect(screen.queryByRole('button', { name: /Hoàn tất/ })).toBeNull();

    bulkApi.bulkSendByFilter.mockResolvedValueOnce({ total: 101, succeeded: 99, failed: 0, details: [], skipped_stale: 2 });
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(101/ }));
    await waitFor(() => expect(bulkApi.bulkSendByFilter.mock.calls[1][0].expected_count).toBe(101));
    expect(await screen.findByText('Bỏ qua vì đã thay đổi: 2')).toBeInTheDocument();
  });

  it('AC6.3: more than 500 eligible blocks the send with the cap message', async () => {
    bulkApi.previewBulkAudience.mockResolvedValue(audience(501));
    renderDrawer();
    expect(await screen.findByText(/Tối đa 500 người\/lần/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tiếp tục/ })).toBeDisabled();
  });

  it('AC6.4: hand-picked selection survives paging and is sent with organization_id', async () => {
    hrApi.listHrCandidates.mockImplementation((_org: string, params: { page: number }) =>
      Promise.resolve({
        items: params.page === 1 ? [row(1), row(2)] : [row(3)],
        total: 11, page: params.page, pageSize: 10, totalPages: 2,
      }),
    );
    mailApi.bulkSendMail.mockResolvedValue({ total: 2, succeeded: 2, failed: 0, details: [] });
    renderDrawer();
    await screen.findByText('Sẽ gửi 100 người');
    fireEvent.click(screen.getByRole('radio', { name: 'Chọn tay' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Ứng viên 1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Ứng viên 3/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Trang trước' }));
    expect(await screen.findByRole('checkbox', { name: /Ứng viên 1/ })).toBeChecked();
    expect(hrApi.listHrCandidates).toHaveBeenCalledWith('org-1', expect.objectContaining({
      campaign_id: A1, invite: 'sendable', mailed: 'not_mailed', page: 2, pageSize: 10,
    }));
    expect(screen.getByText('Người nhận: 2')).toBeInTheDocument();

    await goToConfirm();
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(2/ }));
    await waitFor(() => expect(mailApi.bulkSendMail).toHaveBeenCalledTimes(1));
    expect(mailApi.bulkSendMail.mock.calls[0][0]).toMatchObject({ invite_ids: ['i-1', 'i-3'], organization_id: 'org-1' });
    expect(bulkApi.bulkSendByFilter).not.toHaveBeenCalled();
  });

  it('after a 409 the send button stays locked until the new count has arrived', async () => {
    bulkApi.bulkSendByFilter.mockRejectedValueOnce(new ApiRequestError('Audience changed', 409));
    renderDrawer();
    await screen.findByText('Sẽ gửi 100 người');
    await goToConfirm();
    let release: (value: unknown) => void = () => undefined;
    bulkApi.previewBulkAudience.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ }));
    await waitFor(() => expect(bulkApi.bulkSendByFilter).toHaveBeenCalledTimes(1));
    // Still the old number on screen: a double click must not send it again.
    await waitFor(() => expect(screen.getByRole('button', { name: /Gửi hàng loạt/ })).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt/ }));
    expect(bulkApi.bulkSendByFilter).toHaveBeenCalledTimes(1);
    release(audience(101));
    await waitFor(() => expect(screen.getByRole('button', { name: /Gửi hàng loạt \(101/ })).toBeEnabled());
  });

  it('after a 409 whose recount fails, sending stays locked (old number never re-sent)', async () => {
    bulkApi.bulkSendByFilter.mockRejectedValueOnce(new ApiRequestError('Audience changed', 409));
    renderDrawer();
    await screen.findByText('Sẽ gửi 100 người');
    await goToConfirm();
    bulkApi.previewBulkAudience.mockRejectedValue(new ApiRequestError('Bad Gateway', 502));
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ }));
    await waitFor(() => expect(bulkApi.previewBulkAudience).toHaveBeenCalledTimes(2));
    // Recount settled with an error: nothing is fetching any more, data is still the stale 100.
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith(expect.stringMatching(/thay đổi/), 'warning'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const button = screen.getByRole('button', { name: /Gửi hàng loạt/ });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(bulkApi.bulkSendByFilter).toHaveBeenCalledTimes(1);
  });

  it('the "all matching" mode shows no "(0)" while the count loads', async () => {
    let release: (value: unknown) => void = () => undefined;
    bulkApi.previewBulkAudience.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    renderDrawer();
    const mode = await screen.findByRole('radio', { name: 'Tất cả theo bộ lọc' });
    expect(mode).toHaveTextContent('Tất cả theo bộ lọc');
    expect(screen.queryByRole('radio', { name: /\(0\)/ })).toBeNull();
    release(audience(100));
    expect(await screen.findByRole('radio', { name: 'Tất cả theo bộ lọc (100)' })).toBeInTheDocument();
  });

  it('send errors are short sentences by status, never raw/English server text', async () => {
    bulkApi.bulkSendByFilter.mockRejectedValueOnce(new ApiRequestError('ThrottlerException: Too Many Requests', 429));
    renderDrawer();
    await screen.findByText('Sẽ gửi 100 người');
    await goToConfirm();
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ }));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('Thao tác quá nhanh. Thử lại sau 1 phút.', 'error'));

    bulkApi.bulkSendByFilter.mockRejectedValueOnce(new ApiRequestError('Audience exceeds 500 recipients', 400));
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ }));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('Tối đa 500 người/lần. Hãy thu hẹp phạm vi.', 'error'));

    bulkApi.bulkSendByFilter.mockRejectedValueOnce(new Error('socket hang up'));
    fireEvent.click(screen.getByRole('button', { name: /Gửi hàng loạt \(100/ }));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('Gửi không thành công. Thử lại.', 'error'));
    expect(toast.showToast).not.toHaveBeenCalledWith(expect.stringMatching(/Bulk send failed|Too Many/), 'error');
  });
});
