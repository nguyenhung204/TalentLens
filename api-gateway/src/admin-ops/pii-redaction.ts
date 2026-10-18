/**
 * Server-side PII masking for operator views (DLQ payloads, headers, audit
 * log payloads). The admin console must let an operator understand *why* an
 * event failed without exposing candidate contact data or credentials, so
 * every value that leaves the admin-ops API passes through `redactPii`.
 *
 * Two layers:
 * 1. Keys whose name says "secret/contact" (token, password, email, phone,
 *    authorization, cookie, ...) are replaced wholesale.
 * 2. Every remaining string is scanned for e-mail addresses, phone numbers,
 *    JWTs and bearer tokens embedded in free text (error messages, transcripts).
 */

export const REDACTED = '[redacted]';

/** Lower-cased key fragments that always hide the whole value. */
const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /pass(word|wd)?$/,
  /secret/,
  /token/,
  /api[_-]?key/,
  /authorization/,
  /cookie/,
  /credential/,
  /e[_-]?mail/,
  /phone/,
  /mobile/,
  /otp/,
  /signature/,
];

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** JWT: three base64url segments, the first one starting with "eyJ". */
const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
/**
 * Phone numbers: optional +country code, 9–15 digits possibly separated by
 * spaces, dots or dashes. UUIDs and ISO timestamps never match because their
 * digit runs are broken by letters / colons.
 */
const PHONE_RE = /(?<![\w-])\+?\d(?:[\s.-]?\d){8,14}(?![\w-])/g;

const MAX_DEPTH = 12;

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function redactString(value: string): string {
  return value
    .replace(JWT_RE, REDACTED)
    .replace(BEARER_RE, (_match, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(EMAIL_RE, REDACTED)
    .replace(PHONE_RE, REDACTED);
}

/** Deep copy of `value` with PII masked. Never mutates the input. */
export function redactPii(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) {
    return value.map((item) => redactPii(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] =
      isSensitiveKey(key) &&
      inner !== null &&
      inner !== undefined &&
      inner !== ''
        ? REDACTED
        : redactPii(inner, depth + 1);
  }
  return out;
}

/**
 * DLQ payloads are stored either as JSON or as a JSON string holding the raw
 * Kafka value. Decode the string form when it is JSON so the operator sees a
 * structured (and key-redacted) object instead of one opaque string.
 */
export function redactPayload(payload: unknown): unknown {
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return redactPii(JSON.parse(trimmed));
      } catch {
        // Not JSON after all — fall through to plain-text masking.
      }
    }
  }
  return redactPii(payload);
}
