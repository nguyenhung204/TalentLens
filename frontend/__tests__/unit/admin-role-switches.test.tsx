import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/lib/i18n';
import { AdminApiError } from '@/features/admin/admin-request';
import type { AdminUserView } from '@/features/admin/users-types';

const changeUserRoles = vi.fn();
vi.mock('@/features/admin/users-api', () => ({
  changeUserRoles: (id: string, change: unknown) => changeUserRoles(id, change),
}));
const showToast = vi.fn();
vi.mock('@/components/toast-stack', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
vi.mock('@/components/confirm-dialog', () => ({ confirmModal: vi.fn(async () => true) }));

import { RoleSwitches } from '@/components/admin/people/user-detail-drawer';
import { useAuthStore } from '@/stores/auth-store';

function user(roles: string[]): AdminUserView {
  return {
    id: 'u-1', email: 'hr@corp.vn', fullName: null, roles, disabledAt: null, disabledReason: null,
    lastLoginAt: null, createdAt: '2026-11-01T00:00:00.000Z', organizations: [], organizationCount: 0,
  };
}

function renderSwitches(roles: string[]) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi"><RoleSwitches user={user(roles)} /></I18nProvider>
    </QueryClientProvider>,
  );
}

const recruiter = () => screen.getByRole('switch', { name: 'Nhà tuyển dụng' }) as HTMLInputElement;
const admin = () => screen.getByRole('switch', { name: 'Quản trị viên' }) as HTMLInputElement;

describe('RoleSwitches: the last role cannot be switched off (I5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: { email: 'root@corp.vn', roles: ['admin'] }, isAuthenticated: true });
  });

  it('AC4.7: only "recruiter" -> its switch is disabled with the hint; the admin switch can be turned on', () => {
    const { container } = renderSwitches(['recruiter']);
    expect(recruiter().disabled).toBe(true);
    expect(container.querySelector('[data-self-guard]')?.getAttribute('title')).toBe('Không bỏ được vai trò cuối cùng');
    expect(admin().disabled).toBe(false);
  });

  it('R2: the reason is permanent text and described-by the locked switch', () => {
    renderSwitches(['recruiter']);
    const id = recruiter().getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id as string)?.textContent).toBe('Không bỏ được vai trò cuối cùng');
    expect(admin().getAttribute('aria-describedby')).toBeNull();
  });

  it('AC4.7: candidate + recruiter -> both usable (a candidate role stays)', () => {
    renderSwitches(['candidate', 'recruiter']);
    expect(recruiter().disabled).toBe(false);
    expect(admin().disabled).toBe(false);
  });

  it('recruiter + admin -> both usable (one stays)', () => {
    renderSwitches(['recruiter', 'admin']);
    expect(recruiter().disabled).toBe(false);
    expect(admin().disabled).toBe(false);
  });

  it('AC4.7: NO_ROLES from the server is shown as a localized sentence', async () => {
    changeUserRoles.mockRejectedValue(new AdminApiError('At least one role is required', 400, 'NO_ROLES'));
    renderSwitches(['candidate', 'recruiter']);
    fireEvent.click(recruiter());
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Phải còn ít nhất 1 vai trò', 'error'));
  });
});
