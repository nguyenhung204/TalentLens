/** `cand@example.com` -> `c***@example.com`: keep the first character, hide the rest (at least two stars). */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}${'*'.repeat(Math.max(2, local.length - 1))}@${domain}`;
}
