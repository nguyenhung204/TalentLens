'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SpinnerGap } from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';

interface AuthGuardProps {
  children: React.ReactNode;
}

/**
 * The session cookie is httpOnly, so the only way to know whether we are signed
 * in is to ask the API. Until it answers we render the spinner rather than
 * guessing, which avoids flashing protected content or a false redirect.
 */
export function AuthGuard({ children }: AuthGuardProps) {
  const router = useRouter();
  const [isChecking, setIsChecking] = useState(true);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const restoreSession = useAuthStore((s) => s.restoreSession);

  useEffect(() => {
    let active = true;

    restoreSession().then((hasSession) => {
      if (!active) return;
      setIsChecking(false);
      if (!hasSession) {
        if (typeof window !== 'undefined') {
          sessionStorage.setItem(
            'redirect_after_login',
            window.location.pathname,
          );
        }
        router.replace('/login');
      }
    });

    return () => {
      active = false;
    };
  }, [restoreSession, router]);

  if (isChecking || !isAuthenticated) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-background" role="status" aria-label="Loading">
        <SpinnerGap size={28} className="animate-spin text-accent" aria-hidden="true" />
      </div>
    );
  }

  return <>{children}</>;
}
