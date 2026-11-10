import { createHash } from 'node:crypto';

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

/**
 * Fingerprint of an audience (job 006, A1): sha256 hex of the invite ids,
 * lower-cased, sorted, joined by a newline. Order- and case-insensitive.
 */
export function audienceHash(ids: readonly string[]): string {
  const canonical = ids
    .map((id) => id.toLowerCase())
    .sort()
    .join('\n');
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * By-filter send when the client sent the `audience_hash` it previewed: the
 * recipients must be exactly the previewed set (I1). Any drift, even one
 * fewer, is a 409 so HR reviews the new list; never "send the rest".
 */
export function decideBulkSendByHash(
  ids: readonly string[],
  expectedCount: number,
  expectedHash: string,
  max: number = MAX_BULK_RECIPIENTS,
): BulkSendDecision {
  if (ids.length > max) return { kind: 'too_many' };
  if (ids.length !== expectedCount || audienceHash(ids) !== expectedHash) {
    return { kind: 'changed' };
  }
  return { kind: 'send', skippedStale: 0 };
}
