/** Rules for cloning a delivery as a resend. Pure. */

/** Mirrors MAIL_STATUS.BOUNCED / MAIL_STATUS.FAILED (domain stays free of database/ imports). */
const RESENDABLE_STATUSES: ReadonlySet<string> = new Set(['BOUNCED', 'FAILED']);

export function canResend(status: string): boolean {
  return RESENDABLE_STATUSES.has(status);
}

/**
 * Older deliveries stored the design shell with its placeholders. Such a
 * delivery must be rendered again from the original invite before cloning so a
 * resend cannot reintroduce unresolved variables into a recipient's mailbox.
 * Newer deliveries already hold the final HTML and are cloned unchanged.
 */
export function needsLegacyRerender(htmlBody: string | null): boolean {
  return htmlBody?.includes('{{content_body}}') ?? false;
}

export function resendIdempotencyKey(
  originalKey: string,
  now: number = Date.now(),
): string {
  return `${originalKey}:resend:${now}`;
}
