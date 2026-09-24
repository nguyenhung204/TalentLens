'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/stores/auth-store';

/**
 * Silently redirects an already-authenticated visitor away from the public
 * marketing homepage to their role-appropriate dashboard (admins -> system
 * monitoring, recruiters -> jobs, candidates -> /candidate). Anonymous visitors are left on
 * the marketing page — the previous behavior of "/" auto-redirecting
 * everyone to /login is intentionally removed: "/" is now a real public
 * page, not just an auth gate.
 *
 * Runs as an invisible background check so the marketing page renders
 * immediately for anonymous visitors (no spinner, no blocked paint).
 */
export function AuthRedirect() {
  const router = useRouter();
  const restoreSession = useAuthStore((s) => s.restoreSession);

  useEffect(() => {
    let active = true;
    restoreSession().then((hasSession) => {
      if (!active || !hasSession) return;
      const user = useAuthStore.getState().user;
      const roles = user?.roles ?? [];
      if (roles.includes('admin')) {
        router.replace('/admin/analytics');
      } else if (roles.includes('recruiter')) {
        router.replace('/jobs');
      } else {
        router.replace('/candidate');
      }
    });
    return () => {
      active = false;
    };
  }, [restoreSession, router]);

  return null;
}
