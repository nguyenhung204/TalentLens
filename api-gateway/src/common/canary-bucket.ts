import { createHash } from 'crypto';

/** Locked algorithm shared with ai-service Python / workflow Go. */
export function canaryBucket(sessionId: string, salt: string): number {
  const payload = `${sessionId}:${salt}`;
  const hexDigest = createHash('sha256').update(payload, 'utf8').digest('hex');
  return Number(BigInt(`0x${hexDigest}`) % 100n);
}

export function inCanary(
  sessionId: string,
  percent: number,
  salt = process.env.CANARY_SESSION_SALT || 'talentlens-canary-v1',
): boolean {
  if (percent >= 100) return true;
  if (percent <= 0) return false;
  return canaryBucket(sessionId, salt) < percent;
}
