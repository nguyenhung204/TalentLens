/**
 * Public route group layout — minimal layout with no App Shell.
 * Used for unauthenticated routes: login, register, forgot-password.
 * Requirement 14.7: App Shell SHALL NOT appear on public routes.
 */
export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-4">
      {children}
    </main>
  );
}
