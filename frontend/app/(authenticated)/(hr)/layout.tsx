'use client';

import { HR_WORKSPACE_ROLES, RoleGuard } from '@/components/role-guard';

/**
 * HR workspace routes (dashboard, jobs, candidates, invitations, mail,
 * interviews, reports, organization settings). The `(hr)` route group does not change URLs — it only
 * puts every HR page behind one role gate.
 */
export default function HrWorkspaceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <RoleGuard allowedRoles={HR_WORKSPACE_ROLES} fallbackHref="/candidate">
      {children}
    </RoleGuard>
  );
}
