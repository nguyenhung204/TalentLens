import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/lib/i18n';

const listOutbox = vi.fn();
const getOutboxEvent = vi.fn();
const retryOutboxEvent = vi.fn();
vi.mock('@/features/admin/outbox-api', () => ({
  listOutbox: (q: unknown) => listOutbox(q),
  getOutboxEvent: (id: string) => getOutboxEvent(id),
  retryOutboxEvent: (id: string) => retryOutboxEvent(id),
}));
const confirmModal = vi.fn();
vi.mock('@/components/confirm-dialog', () => ({ confirmModal: (o: unknown) => confirmModal(o) }));
const showToast = vi.fn();
vi.mock('@/components/toast-stack', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import OutboxPage from '@/app/(authenticated)/admin/incidents/outbox/page';
import { AdminApiError } from '@/features/admin/admin-request';

const ID = '00000000-0000-4000-8000-0000000000aa';
const failed = {
  id: ID,
  topic: 'session.created',
  eventType: 'session.created',
  aggregateType: 'session',
  aggregateId: 's-1',
  status: 'failed',
  retryCount: 5,
  errorMessage: 'broker down',
  createdAt: '2026-11-08T01:00:00.000Z',
  nextAttemptAt: null,
};
const page = (items: unknown[], total = items.length) => ({
  items,
  total,
  page: 1,
  pageSize: 20,
  totalPages: Math.max(1, Math.ceil(total / 20)),
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">
        <OutboxPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { invalidate };
}

/** DataTable also renders a card list; scope queries to the table. */
async function failedRow(): Promise<HTMLElement> {
  const table = await screen.findByRole('table');
  return (await within(table).findByText('broker down')).closest('tr') as HTMLElement;
}

describe('Admin outbox page (AC7.1, AC7.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirmModal.mockResolvedValue(true);
  });

  it('lists failed rows first and pages on the server', async () => {
    listOutbox.mockResolvedValue(page([failed], 45));
    renderPage();
    expect(await within(await screen.findByRole('table')).findByText('broker down')).toBeTruthy();
    expect(listOutbox).toHaveBeenCalledWith({ status: 'failed', topic: undefined, page: 1, pageSize: 20 });
    fireEvent.click(screen.getByRole('tab', { name: 'Đang chờ' }));
    await waitFor(() =>
      expect(listOutbox).toHaveBeenLastCalledWith({ status: 'pending', topic: undefined, page: 1, pageSize: 20 }),
    );
  });

  it('retries a failed row: the row leaves the Failed tab and ops status is refreshed', async () => {
    listOutbox.mockResolvedValueOnce(page([failed])).mockResolvedValue(page([]));
    retryOutboxEvent.mockResolvedValue({ id: ID, status: 'pending', via: 'direct' });
    const { invalidate } = renderPage();
    const row = await failedRow();
    fireEvent.click(within(row).getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(retryOutboxEvent).toHaveBeenCalledWith(ID));
    await waitFor(() => expect(within(screen.getByRole('table')).queryByText('broker down')).toBeNull());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['admin', 'ops-status'] });
    expect(showToast).toHaveBeenCalledWith('Đã đưa lại hàng đợi gửi', 'success');
  });

  it('does nothing when the confirm is cancelled', async () => {
    listOutbox.mockResolvedValue(page([failed]));
    confirmModal.mockResolvedValue(false);
    renderPage();
    const row = await failedRow();
    fireEvent.click(within(row).getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(confirmModal).toHaveBeenCalled());
    expect(retryOutboxEvent).not.toHaveBeenCalled();
  });

  it('shows NOT_FAILED as a localized message', async () => {
    listOutbox.mockResolvedValue(page([failed]));
    retryOutboxEvent.mockRejectedValue(new AdminApiError('Outbox event is not failed', 409, 'NOT_FAILED'));
    renderPage();
    const row = await failedRow();
    fireEvent.click(within(row).getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Sự kiện không còn ở trạng thái lỗi', 'error'));
  });

  it('opens the detail with the redacted payload', async () => {
    listOutbox.mockResolvedValue(page([failed]));
    getOutboxEvent.mockResolvedValue({ ...failed, payload: { email: '[redacted]' }, openDeadLetterId: 'd-1' });
    renderPage();
    const row = await failedRow();
    fireEvent.click(within(row).getByRole('button', { name: 'session.created' }));
    expect(await screen.findByText(/\[redacted\]/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Còn mở · Xem' })).toBeTruthy();
  });

  it('keeps the page when the list fails', async () => {
    listOutbox.mockRejectedValue(new Error('Không tải được outbox'));
    renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Outbox' })).toBeTruthy();
  });

  it('a list error never shows "no failed events" (error != empty)', async () => {
    listOutbox.mockRejectedValue(new Error('Internal server error'));
    renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Không có sự kiện lỗi')).toBeNull();
    expect(screen.queryByText('Internal server error')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });
  it('AC4.3: a failed event keeps "Thử lại" in the drawer footer, outside the scrolling body', async () => {
    listOutbox.mockResolvedValue(page([failed]));
    getOutboxEvent.mockResolvedValue({ ...failed, payload: { a: 1 }, openDeadLetterId: null });
    renderPage();
    const row = await failedRow();
    fireEvent.click(within(row).getByRole('button', { name: 'session.created' }));
    const drawer = await screen.findByRole('dialog');
    const retry = await within(drawer).findByRole('button', { name: 'Thử lại' });
    expect(retry.closest('.overflow-y-auto')).toBeNull();
    expect(drawer.contains(retry)).toBe(true);
  });
});
