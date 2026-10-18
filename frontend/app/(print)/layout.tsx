'use client';

import { AuthGuard } from '@/components/auth-guard';
import { HR_WORKSPACE_ROLES, RoleGuard } from '@/components/role-guard';

/**
 * Print views of HR pages. Same session and role gate as the HR workspace,
 * but without the app shell (topbar, sidebar), so the printed page holds only
 * the document. The `(print)` route group does not change URLs.
 */
export default function PrintLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AuthGuard>
      <RoleGuard allowedRoles={HR_WORKSPACE_ROLES} fallbackHref="/candidate">
        {children}
      </RoleGuard>
    </AuthGuard>
  );
}
