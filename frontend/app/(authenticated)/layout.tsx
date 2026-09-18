'use client';

import { useEffect, useState } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { Sidebar } from '@/components/sidebar';
import { Topbar } from '@/components/topbar';
import { MobileDrawer } from '@/components/mobile-drawer';
import { useOrgStore } from '@/stores/org-store';

/**
 * Authenticated app shell — editorial product layout.
 *
 * Structure:
 *   ┌─────────────────────────────────────┐
 *   │ Topbar  (h-14, full width)          │
 *   ├──────────┬──────────────────────────┤
 *   │ Sidebar  │ <main> content area      │
 *   │ (lg+)    │ max-w-[1280px] centered  │
 *   └──────────┴──────────────────────────┘
 *
 * Design intent:
 * - The shell chrome (topbar + sidebar) is deliberately recessive: bg-surface
 *   (white in light mode), flat, bordered. All visual weight belongs to content.
 * - Main content uses max-w-[1280px] so it never becomes a full-viewport
 *   sprawl on ultra-wide monitors — content stays in a readable measure.
 * - Horizontal padding is generous (px-7 / px-8) so content doesn't hug
 *   the sidebar edge; vertical padding gives sections room to breathe.
 * - overflow-hidden on the outer shell prevents double scrollbars; only
 *   #main-content scrolls.
 */
export default function AuthenticatedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const fetchOrgs = useOrgStore((state) => state.fetchOrgs);

  useEffect(() => {
    void fetchOrgs();
  }, [fetchOrgs]);

  return (
    <AuthGuard>
      <div className="flex h-dvh flex-col overflow-hidden bg-background">

        <Topbar onMenuToggle={() => setDrawerOpen(true)} />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Sidebar: always rendered on lg+, collapsed/expanded via UI store */}
          <Sidebar />

          <main
            id="main-content"
            className="min-w-0 flex-1 overflow-y-auto bg-background"
          >
            <div className="mx-auto w-full max-w-[1280px] px-7 py-7 lg:px-8 lg:py-8">
              {children}
            </div>
          </main>
        </div>

        {/* Mobile drawer: only for small screens */}
        <MobileDrawer isOpen={drawerOpen} onClose={() => setDrawerOpen(false)} />

      </div>
    </AuthGuard>
  );
}
