/** Rules of the campaign-wide invitation mail ("send to everyone matching"). */

export const MAX_BULK_RECIPIENTS = 500;
export const AUDIENCE_SAMPLE_SIZE = 5;

export const BULK_AUDIENCE_SCOPES = [
  'not_mailed',
  'mailed',
  'expiring',
  'all',
] as const;
export type BulkAudienceScope = (typeof BULK_AUDIENCE_SCOPES)[number];

/** Default `not_mailed`: re-sending identical mail after SENT would mail again. */
export function parseAudienceScope(
  raw: string | undefined | null,
): BulkAudienceScope {
  return (BULK_AUDIENCE_SCOPES as readonly string[]).includes(raw ?? '')
    ? (raw as BulkAudienceScope)
    : 'not_mailed';
}

export type BulkSendDecision =
  | { kind: 'too_many' }
  | { kind: 'changed' }
  | { kind: 'send'; skippedStale: number };

/**
 * `resolved` = recipients matching the filter now, `expected` = the count HR
 * confirmed in the preview. More than the cap → refuse. More than HR saw →
 * refuse (someone HR never saw would get mail). Fewer → send the rest and
 * report the difference as stale (expired, revoked or already mailed since).
 */
export function decideBulkSend(
  resolved: number,
  expected: number,
  max: number = MAX_BULK_RECIPIENTS,
): BulkSendDecision {
  if (resolved > max) return { kind: 'too_many' };
  if (resolved > expected) return { kind: 'changed' };
  return { kind: 'send', skippedStale: expected - resolved };
}
