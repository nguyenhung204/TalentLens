'use client';

import { useEffect, useState } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { Sidebar } from '@/components/sidebar';
import { Topbar } from '@/components/topbar';
import { MobileDrawer } from '@/components/mobile-drawer';
import { DesktopOnlyGate } from '@/components/desktop-only-gate';
import { useOrgStore } from '@/stores/org-store';
import { useAuthStore } from '@/stores/auth-store';

/**
 * Authenticated app shell — editorial product layout.
 *
 * Structure:
 *   ┌─────────────────────────────────────┐
 *   │ Topbar  (h-14, full width)          │
 *   ├──────────┬──────────────────────────┤
 *   │ Sidebar  │ <main> content area      │
 *   │ (lg+)    │ centered container       │
 *   └──────────┴──────────────────────────┘
 *
 * For Candidate accounts:
 * - Left sidebar is removed (candidates do not have a backoffice admin nav).
 * - Layout uses a focused, spacious container for interview history and profile.
 */
export default function AuthenticatedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const fetchOrgs = useOrgStore((state) => state.fetchOrgs);
  const user = useAuthStore((state) => state.user);

  const isAdmin = user?.roles?.includes('admin') ?? false;
  const isHr = !isAdmin && (user?.roles?.includes('recruiter') ?? false);
  const isCandidate = !isAdmin && !isHr;

  useEffect(() => {
    void fetchOrgs();
  }, [fetchOrgs]);

  return (
    <DesktopOnlyGate>
    <AuthGuard>
      <div className="flex h-dvh flex-col overflow-hidden bg-background">

        <Topbar onMenuToggle={() => setDrawerOpen(true)} hideMenuToggle={isCandidate} />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Sidebar: rendered for HR and Admins only. Candidates have a clean, focused portal */}
          {!isCandidate && <Sidebar />}

          <main
            id="main-content"
            className="min-w-0 flex-1 overflow-y-auto bg-background"
          >
            <div
              className={`mx-auto w-full ${
                isCandidate
                  ? 'max-w-4xl px-4 py-8 sm:px-6'
                  : 'max-w-[1280px] px-7 py-7 lg:px-8 lg:py-8'
              }`}
            >
              {children}
            </div>
          </main>
        </div>

        {/* Mobile drawer: only for HR/Admin navigation */}
        {!isCandidate && (
          <MobileDrawer isOpen={drawerOpen} onClose={() => setDrawerOpen(false)} />
        )}

      </div>
    </AuthGuard>
    </DesktopOnlyGate>
  );
}
