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

function audience(eligible: number) {
  return {
    campaign_id: A1,
    eligible,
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

/** Confirm step with 100, send → 409; the recount answers with `next`. */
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

describe('bulk-send drawer after a 409', () => {
  it('a recount landing in the same millisecond still unlocks and shows the change', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_900_000_000_000);
    await hit409(() => Promise.resolve(audience(101)));
    expect(await screen.findByText('Số người đã đổi: 100 → 101')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gửi hàng loạt \(101/ })).toBeEnabled();
  });

  it('picking another scope after the 409 drops the "count changed" notice', async () => {
    await hit409(() => Promise.resolve(audience(101)));
    await screen.findByText('Số người đã đổi: 100 → 101');
    fireEvent.click(screen.getByRole('button', { name: /Quay lại/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Quay lại/ }));
    bulkApi.previewBulkAudience.mockResolvedValue(audience(90));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Phạm vi' }), { target: { value: 'all' } });
    await screen.findByText('Sẽ gửi 90 người');
    await goToConfirm();
    expect(await screen.findByText('Gửi tới 90 người')).toBeInTheDocument();
    expect(screen.queryByText(/Số người đã đổi/)).toBeNull();
    expect(screen.getByRole('button', { name: /Gửi hàng loạt \(90/ })).toBeEnabled();
  });

  it('a failed recount says so on the confirm step; "Thử lại" recounts and unlocks', async () => {
    await hit409(() => Promise.reject(new ApiRequestError('Bad Gateway', 502)));
    expect(await screen.findByText('Máy chủ đang lỗi. Thử lại sau.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gửi hàng loạt/ })).toBeDisabled();
    bulkApi.previewBulkAudience.mockResolvedValue(audience(101));
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Gửi hàng loạt \(101/ })).toBeEnabled());
    expect(screen.queryByText('Máy chủ đang lỗi. Thử lại sau.')).toBeNull();
    expect(screen.getByText('Số người đã đổi: 100 → 101')).toBeInTheDocument();
  });
});
