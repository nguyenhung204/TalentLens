'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SpinnerGap } from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';

interface AdminGuardProps {
  children: React.ReactNode;
}

export function AdminGuard({ children }: AdminGuardProps) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const restoreSession = useAuthStore((s) => s.restoreSession);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    restoreSession().finally(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, [restoreSession]);

  useEffect(() => {
    if (!ready) return;
    if (!user?.roles?.includes('admin')) {
      router.replace('/campaigns');
    }
  }, [ready, user, router]);

  if (!ready || !user?.roles?.includes('admin')) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center" role="status">
        <SpinnerGap size={28} className="animate-spin text-accent" aria-hidden="true" />
      </div>
    );
  }

  return <>{children}</>;
}
