'use client';

import { ADMIN_ROLES, RoleGuard } from './role-guard';

interface AdminGuardProps {
  children: React.ReactNode;
}

/** Admin-only subtree; other signed-in users land on the HR workspace. */
export function AdminGuard({ children }: AdminGuardProps) {
  return (
    <RoleGuard allowedRoles={ADMIN_ROLES} fallbackHref="/jobs">
      {children}
    </RoleGuard>
  );
}
