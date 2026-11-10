import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/lib/i18n';
import { AdminApiError } from '@/features/admin/admin-request';
import type { AdminUserView } from '@/features/admin/users-types';

const listAdminUsers = vi.fn();
const getAdminUser = vi.fn();
const lockUser = vi.fn();
const changeUserRoles = vi.fn();
vi.mock('@/features/admin/users-api', () => ({
  listAdminUsers: (q: unknown) => listAdminUsers(q),
  getAdminUser: (id: string) => getAdminUser(id),
  lockUser: (id: string, reason: string) => lockUser(id, reason),
  unlockUser: vi.fn(),
  changeUserRoles: (id: string, change: unknown) => changeUserRoles(id, change),
}));
const showToast = vi.fn();
vi.mock('@/components/toast-stack', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
const confirmModal = vi.fn(async (...args: unknown[]) => args.length >= 0);
vi.mock('@/components/confirm-dialog', () => ({ confirmModal: (...a: unknown[]) => confirmModal(...a) }));
const replace = vi.fn();
const searchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => '/admin/people/users',
  useSearchParams: () => searchParams,
}));

import UsersPage from '@/app/(authenticated)/admin/people/users/page';
import { useAuthStore } from '@/stores/auth-store';

const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

function user(id: string, email: string, roles: string[]): AdminUserView {
  return {
    id,
    email,
    fullName: null,
    roles,
    disabledAt: null,
    disabledReason: null,
    lastLoginAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    organizations: [],
    organizationCount: 0,
  };
}

const me = user(ME, 'admin@corp.vn', ['admin']);
const other = user(OTHER, 'boss@corp.vn', ['candidate', 'admin']);

/** DataTable renders a desktop table and mobile cards: query inside the table. */
async function inTable(testId: string): Promise<HTMLElement> {
  return within(await screen.findByRole('table')).findByTestId(testId);
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">
        <UsersPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('Admin users page (AC4.9)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: { email: 'Admin@corp.vn', roles: ['admin'] }, isAuthenticated: true });
    listAdminUsers.mockResolvedValue({ items: [me, other], total: 2, page: 1, pageSize: 20, totalPages: 1 });
  });

  it('requests page 1 of 20 and disables the lock button on the signed-in admin row', async () => {
    renderPage();
    const own = await inTable(`lock-${ME}`);
    expect(listAdminUsers).toHaveBeenCalledWith({ q: undefined, role: undefined, status: undefined, page: 1, pageSize: 20 });
    expect((own as HTMLButtonElement).disabled).toBe(true);
    expect(own.closest('[data-self-guard]')?.getAttribute('title')).toBe('Không thể thao tác trên tài khoản của bạn');
    expect(((await inTable(`lock-${OTHER}`)) as HTMLButtonElement).disabled).toBe(false);
  });

  it('locking requires a reason of at least 3 characters', async () => {
    lockUser.mockResolvedValue({ user: { ...other, disabledAt: '2026-11-08T00:00:00Z' }, sessionRevocation: 'deferred' });
    renderPage();
    fireEvent.click(await inTable(`lock-${OTHER}`));
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'Khóa' });
    fireEvent.change(within(dialog).getByLabelText('Lý do'), { target: { value: ' ab ' } });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Lý do'), { target: { value: 'spam' } });
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(lockUser).toHaveBeenCalledWith(OTHER, 'spam'));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('Đã khóa; phiên cũ hết hạn trong ít phút (tối đa 2 giờ nếu đang phỏng vấn)', 'info'),
    );
  });

  it('shows the LAST_ADMIN message when removing an admin fails', async () => {
    getAdminUser.mockResolvedValue(other);
    changeUserRoles.mockRejectedValue(new AdminApiError('At least one active admin must remain', 409, 'LAST_ADMIN'));
    renderPage();
    const row = (await inTable(`lock-${OTHER}`)).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Chi tiết' }));
    const drawer = await screen.findByRole('dialog');
    const adminSwitch = await within(drawer).findByRole('switch', { name: 'Quản trị viên' });
    fireEvent.click(adminSwitch);
    await waitFor(() => expect(changeUserRoles).toHaveBeenCalledWith(OTHER, { admin: false, recruiter: false }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Phải còn ít nhất 1 quản trị viên', 'error'));
  });

  it('disables the admin switch on your own account', async () => {
    getAdminUser.mockResolvedValue(me);
    renderPage();
    const row = (await inTable(`lock-${ME}`)).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Chi tiết' }));
    const drawer = await screen.findByRole('dialog');
    const adminSwitch = await within(drawer).findByRole('switch', { name: 'Quản trị viên' });
    expect((adminSwitch as HTMLInputElement).disabled).toBe(true);
    expect((within(drawer).getByRole('switch', { name: 'Nhà tuyển dụng' }) as HTMLInputElement).disabled).toBe(false);
  });

  it('debounces the search box into ?q= and resets the page', async () => {
    renderPage();
    await inTable(`lock-${ME}`);
    fireEvent.change(screen.getByLabelText('Tìm email hoặc tên'), { target: { value: 'ann' } });
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/admin/people/users?q=ann', { scroll: false }), {
      timeout: 1000,
    });
  });

  it('role confirm says what is removed and for whom; a deferred revocation is reported', async () => {
    getAdminUser.mockResolvedValue(other);
    changeUserRoles.mockResolvedValue({ user: { ...other, roles: [] }, sessionRevocation: 'deferred' });
    renderPage();
    const row = (await inTable(`lock-${OTHER}`)).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Chi tiết' }));
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(await within(drawer).findByRole('switch', { name: 'Quản trị viên' }));
    await waitFor(() =>
      expect(confirmModal).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Bỏ quyền Quản trị viên?',
          description: expect.stringContaining('boss@corp.vn'),
          variant: 'destructive',
        }),
      ),
    );
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('Đã đổi vai trò; phiên cũ hết hạn trong ít phút (tối đa 2 giờ nếu đang phỏng vấn)', 'info'),
    );
  });

  it('a list error never shows "no matching users" (error != empty)', async () => {
    listAdminUsers.mockRejectedValue(new Error('Internal server error'));
    renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Không có người dùng phù hợp')).toBeNull();
    expect(screen.queryByText('Internal server error')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
