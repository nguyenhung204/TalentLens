import type { Metadata } from 'next';
import { DesktopOnlyGate } from '@/components/desktop-only-gate';

/**
 * Public route group layout — minimal layout with no App Shell.
 * Used for unauthenticated routes: login, register, forgot-password.
 * Requirement 14.7: App Shell SHALL NOT appear on public routes.
 *
 * noindex here is defense-in-depth alongside the robots.txt disallow rules
 * in app/robots.ts — auth forms have no organic-search intent and should
 * never appear in results even if linked externally.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <DesktopOnlyGate>
      <main className="flex h-full flex-col items-center justify-center overflow-y-auto p-4">
        {children}
      </main>
    </DesktopOnlyGate>
  );
}
