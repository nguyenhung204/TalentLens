'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SpinnerGap } from '@phosphor-icons/react';
import { getToken } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';

interface AuthGuardProps {
  children: React.ReactNode;
}

export function AuthGuard({ children }: AuthGuardProps) {
  const router = useRouter();
  const [isChecking, setIsChecking] = useState(true);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const restoreSession = useAuthStore((s) => s.restoreSession);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      if (typeof window !== 'undefined') sessionStorage.setItem('redirect_after_login', window.location.pathname);
      router.replace('/login');
      return;
    }
    restoreSession();
    setIsChecking(false);
  }, [restoreSession, router]);

  if (isChecking || !isAuthenticated) {
    if (!isChecking && !isAuthenticated) {
      if (typeof window !== 'undefined') sessionStorage.setItem('redirect_after_login', window.location.pathname);
      router.replace('/login');
    }
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-background" role="status" aria-label="Loading">
        <SpinnerGap size={28} className="animate-spin text-accent" aria-hidden="true" />
      </div>
    );
  }

  return <>{children}</>;
}
