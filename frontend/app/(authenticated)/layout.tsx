'use client';

import { useState } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { Sidebar } from '@/components/sidebar';
import { Topbar } from '@/components/topbar';
import { MobileDrawer } from '@/components/mobile-drawer';

export default function AuthenticatedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  return (
    <AuthGuard>
      <div className="flex h-dvh flex-col overflow-hidden bg-background">
        <Topbar onMenuToggle={() => setDrawerOpen(true)} />
        <div className="flex min-h-0 flex-1">
          <Sidebar />
          <main id="main-content" className="min-w-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-[90%] py-6 lg:py-8">{children}</div>
          </main>
        </div>
        <MobileDrawer isOpen={drawerOpen} onClose={() => setDrawerOpen(false)} />
      </div>
    </AuthGuard>
  );
}
