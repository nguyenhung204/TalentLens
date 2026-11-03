import { apiFetch } from '@/lib/api-client';
import type {
  ClaimInviteOutcome,
  ConsentInput,
  InviteInfo,
} from './types';

/**
 * Verify an invite token. Resolves to null when the gateway rejects it
 * (unknown/garbled token); network errors propagate to the caller.
 */
export async function verifyInvite(token: string): Promise<InviteInfo | null> {
  const res = await apiFetch(`/invites/verify/${token}`);
  if (!res.ok) return null;
  return (await res.json()) as InviteInfo;
}

/**
 * Claim the invite for the signed-in user. The scoped session JWT arrives as
 * an httpOnly cookie set by this response. Status codes are mapped to the
 * outcomes the landing flow reacts to (401 -> login, 410 -> expired).
 */
export async function claimInvite(token: string): Promise<ClaimInviteOutcome> {
  const res = await apiFetch(`/invites/${token}/claim`, { method: 'POST' });
  if (res.status === 401) return { kind: 'unauthorized' };
  if (res.status === 410) return { kind: 'gone' };
  if (!res.ok) return { kind: 'failed' };
  return { kind: 'ok', result: await res.json() };
}

/** Record the candidate's consent for a claimed session. Resolves to `ok`. */
export async function submitConsent(input: ConsentInput): Promise<boolean> {
  const res = await apiFetch('/consents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return res.ok;
}
