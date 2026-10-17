import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

import { HR_WORKSPACE_ROLES, RoleGuard } from '@/components/role-guard';
import { AdminGuard } from '@/components/admin-guard';
import { useAuthStore } from '@/stores/auth-store';
import type { SessionUser } from '@/features/auth/types';

function signIn(roles: string[]) {
  useAuthStore.setState({
    user: { id: 'u1', email: 'u1@example.com', roles } as unknown as SessionUser,
    isAuthenticated: true,
  });
}

function renderHrPage() {
  return render(
    <RoleGuard allowedRoles={HR_WORKSPACE_ROLES} fallbackHref="/candidate">
      <p>HR content</p>
    </RoleGuard>,
  );
}

describe('RoleGuard', () => {
  beforeEach(() => {
    replace.mockClear();
  });

  it('keeps a candidate out of the HR workspace', () => {
    signIn(['candidate']);
    renderHrPage();
    expect(screen.queryByText('HR content')).toBeNull();
    expect(replace).toHaveBeenCalledWith('/candidate');
  });

  it.each([['recruiter'], ['admin']])('lets a %s into the HR workspace', (role) => {
    signIn([role]);
    renderHrPage();
    expect(screen.getByText('HR content')).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it('hides content until the user is known', () => {
    useAuthStore.setState({ user: null, isAuthenticated: false });
    renderHrPage();
    expect(screen.queryByText('HR content')).toBeNull();
  });

  it('AdminGuard keeps recruiters out of admin pages', () => {
    signIn(['recruiter']);
    render(
      <AdminGuard>
        <p>Admin content</p>
      </AdminGuard>,
    );
    expect(screen.queryByText('Admin content')).toBeNull();
    expect(replace).toHaveBeenCalledWith('/jobs');
  });
});
