'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { SpinnerGap } from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';

/** Role names as issued by the API in `SessionUser.roles`. */
export type AppRole = 'admin' | 'recruiter';

/** HR workspace (jobs, candidates, mail, reports, …): recruiters and admins. */
export const HR_WORKSPACE_ROLES: readonly AppRole[] = ['recruiter', 'admin'];
export const ADMIN_ROLES: readonly AppRole[] = ['admin'];

interface RoleGuardProps {
  /** The user needs at least one of these roles to see the children. */
  allowedRoles: readonly AppRole[];
  /** Where a signed-in user without the role is sent. */
  fallbackHref: string;
  children: React.ReactNode;
}

/**
 * Client-side role gate for a route subtree. Always rendered under
 * (authenticated)/layout, whose AuthGuard has already completed the one
 * session restore — do not trigger a second request here. Until the role is
 * known, protected content stays hidden. The API still enforces roles; this
 * only keeps the wrong workspace from rendering.
 */
export function RoleGuard({ allowedRoles, fallbackHref, children }: RoleGuardProps) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const allowed = allowedRoles.some((role) => user?.roles?.includes(role));

  useEffect(() => {
    if (!allowed) {
      router.replace(fallbackHref);
    }
  }, [allowed, fallbackHref, router]);

  if (!allowed) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center" role="status">
        <SpinnerGap size={28} className="animate-spin text-accent" aria-hidden="true" />
      </div>
    );
  }

  return <>{children}</>;
}
