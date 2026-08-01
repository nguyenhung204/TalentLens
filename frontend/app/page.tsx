'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { SpinnerGap } from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';

/**
 * Role-based home: recruiters/admins → HR campaigns dashboard;
 * candidates → invite landing hint / dashboard history.
 */
export default function Home() {
  const router = useRouter();
  const restoreSession = useAuthStore((s) => s.restoreSession);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  useEffect(() => {
    let active = true;
    restoreSession().then((hasSession) => {
      if (active && !hasSession) router.replace('/login');
    });
    return () => {
      active = false;
    };
  }, [restoreSession, router]);

  useEffect(() => {
    if (!isAuthenticated || !user) return;
    const roles = user.roles ?? [];
    if (roles.includes('recruiter') || roles.includes('admin')) {
      router.replace('/campaigns');
      return;
    }
    router.replace('/candidate');
  }, [isAuthenticated, user, router]);

  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background" role="status">
      <SpinnerGap size={28} className="animate-spin text-accent" aria-hidden="true" />
    </div>
  );
}
