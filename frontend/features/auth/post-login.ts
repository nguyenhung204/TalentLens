/**
 * Where to send a user right after a successful sign-in (password or Google).
 * A stored `redirect_after_login` (set by guards and invite links) wins and is
 * consumed once; otherwise the landing page follows the strongest role.
 */
export function consumePostLoginPath(roles: readonly string[]): string {
  if (typeof window !== 'undefined') {
    const stored = sessionStorage.getItem('redirect_after_login');
    if (stored) {
      sessionStorage.removeItem('redirect_after_login');
      return stored;
    }
  }
  if (roles.includes('admin')) return '/admin/monitor';
  if (roles.includes('recruiter')) return '/jobs';
  return '/candidate';
}
