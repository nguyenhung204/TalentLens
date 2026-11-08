import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/lib/i18n';
import { ApiRequestError } from '@/lib/api-client';

const listAuditLogsPage = vi.fn();
vi.mock('@/features/admin/api', () => ({
  listAuditLogsPage: (q: unknown) => listAuditLogsPage(q),
}));

import AuditLogsPage from '@/app/(authenticated)/admin/incidents/audit-logs/page';

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">
        <AuditLogsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

/** Round 2: an error is never drawn as "no entries"; new actions have labels. */
describe('Audit logs page (numbered pages)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a load error hides the table and its empty message (error != empty)', async () => {
    listAuditLogsPage.mockRejectedValue(new ApiRequestError('Internal server error', 500));
    renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Chưa có nhật ký nào khớp bộ lọc')).toBeNull();
    expect(screen.queryByText('Internal server error')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('a 503 statement timeout suggests a date filter, without a retry button', async () => {
    listAuditLogsPage.mockRejectedValue(new ApiRequestError('timed out', 503));
    renderPage();
    expect(await screen.findByText('Truy vấn quá lâu. Hãy lọc theo ngày.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Thử lại' })).toBeNull();
  });

  it('labels the admin-console actions in Vietnamese', async () => {
    listAuditLogsPage.mockResolvedValue({
      items: [
        {
          id: 'a1',
          createdAt: '2026-11-08T01:00:00.000Z',
          actorUserId: 'u1',
          actorEmail: 'admin@example.com',
          action: 'admin_user.lock',
          entityType: 'user',
          entityId: 'u2',
          organizationId: null,
          payload: { reason: 'spam' },
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    });
    renderPage();
    expect((await screen.findAllByText('Khóa tài khoản')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Người dùng').length).toBeGreaterThan(0);
  });
});
