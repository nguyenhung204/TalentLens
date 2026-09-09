'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { SpinnerGap } from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';

interface AdminGuardProps {
  children: React.ReactNode;
}

export function AdminGuard({ children }: AdminGuardProps) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);

  useEffect(() => {
    if (!user?.roles?.includes('admin')) {
      router.replace('/campaigns');
    }
  }, [user, router]);

  // AdminGuard is always rendered under (authenticated)/layout, whose
  // AuthGuard has already completed the one session restore. Do not trigger a
  // second request here; until the role is available, keep protected content
  // hidden.
  if (!user?.roles?.includes('admin')) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center" role="status">
        <SpinnerGap size={28} className="animate-spin text-accent" aria-hidden="true" />
      </div>
    );
  }

  return <>{children}</>;
}
