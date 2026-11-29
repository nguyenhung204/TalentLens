import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set([
  'https://accounts.google.com',
  'accounts.google.com',
]);
/** Tolerated clock difference between Google and this host. */
const CLOCK_SKEW_SECONDS = 60;
const DEFAULT_JWKS_TTL_MS = 60 * 60 * 1000;
const MAX_TOKEN_LENGTH = 8192;

export interface GoogleJwk {
  kid: string;
  kty: string;
  alg?: string;
  n?: string;
  e?: string;
}

/** What the platform trusts from a verified Google ID token. */
export interface GoogleClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

export interface VerifyOptions {
  clientId: string;
  /** Looks up Google's signing key by `kid`; null when unknown. */
  keyFor: (kid: string) => Promise<GoogleJwk | null>;
  /** Epoch seconds (injectable for tests). */
  nowSeconds?: number;
}

function invalid(): UnauthorizedException {
  // One message for every failure: it never tells a caller which check failed.
  return new UnauthorizedException('Invalid Google credential');
}

function decodeJson(part: string): Record<string, unknown> {
  const value: unknown = JSON.parse(
    Buffer.from(part, 'base64url').toString('utf8'),
  );
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('not an object');
  }
  return value as Record<string, unknown>;
}

/**
 * Verifies a Google ID token: RS256 signature against Google's published key,
 * then `iss`, `aud`, `exp` (and `iat`), and shape of `sub` / `email`.
 * `email_verified` is reported, not enforced: the sign-in use case decides.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  options: VerifyOptions,
): Promise<GoogleClaims> {
  if (!idToken || idToken.length > MAX_TOKEN_LENGTH) throw invalid();
  const parts = idToken.split('.');
  if (parts.length !== 3) throw invalid();
  const [headerPart, payloadPart, signaturePart] = parts;

  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = decodeJson(headerPart);
    payload = decodeJson(payloadPart);
  } catch {
    throw invalid();
  }

  // Pin the algorithm: never trust `alg` from the token (none / HS256 tricks).
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw invalid();

  const jwk = await options.keyFor(header.kid);
  if (!jwk || jwk.kty !== 'RSA' || !jwk.n || !jwk.e) throw invalid();

  let signatureOk = false;
  try {
    const key = crypto.createPublicKey({
      key: { kty: 'RSA', n: jwk.n, e: jwk.e },
      format: 'jwk',
    });
    signatureOk = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      key,
      Buffer.from(signaturePart, 'base64url'),
    );
  } catch {
    throw invalid();
  }
  if (!signatureOk) throw invalid();

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const { iss, aud, exp, iat, sub, email, name } = payload;
  if (typeof iss !== 'string' || !GOOGLE_ISSUERS.has(iss)) throw invalid();
  if (aud !== options.clientId) throw invalid();
  if (typeof exp !== 'number' || exp + CLOCK_SKEW_SECONDS <= now) {
    throw invalid();
  }
  if (typeof iat === 'number' && iat - CLOCK_SKEW_SECONDS > now)
    throw invalid();
  if (typeof sub !== 'string' || !sub || sub.length > 255) throw invalid();
  if (typeof email !== 'string' || !email.includes('@') || email.length > 255) {
    throw invalid();
  }

  return {
    sub,
    email: email.trim().toLowerCase(),
    emailVerified:
      payload.email_verified === true || payload.email_verified === 'true',
    name: typeof name === 'string' && name.trim() ? name.trim() : null,
  };
}

/**
 * Production verifier: fetches Google's signing keys over HTTPS (cached by
 * `Cache-Control: max-age`) and delegates to `verifyGoogleIdToken`. Tests
 * replace this provider; nothing in the automated suite reaches the network.
 */
@Injectable()
export class GoogleIdTokenVerifier {
  private readonly logger = new Logger(GoogleIdTokenVerifier.name);
  private keys = new Map<string, GoogleJwk>();
  private expiresAt = 0;
  private fetchedAt = 0;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly config: ConfigService) {}

  get clientId(): string | null {
    return this.config.get<string>('GOOGLE_CLIENT_ID')?.trim() || null;
  }

  get enabled(): boolean {
    return this.clientId !== null;
  }

  async verify(idToken: string): Promise<GoogleClaims> {
    const clientId = this.clientId;
    if (!clientId) {
      throw new ServiceUnavailableException('Google sign-in is not configured');
    }
    return verifyGoogleIdToken(idToken, {
      clientId,
      keyFor: (kid) => this.keyFor(kid),
    });
  }

  private async keyFor(kid: string): Promise<GoogleJwk | null> {
    if (Date.now() >= this.expiresAt) await this.refresh();
    const cached = this.keys.get(kid);
    if (cached) return cached;
    // Unknown kid inside the TTL: Google may have just rotated. One refetch,
    // throttled so a flood of forged `kid`s cannot turn into a fetch flood.
    if (Date.now() - this.fetchedAt > 30_000) {
      await this.refresh();
    }
    return this.keys.get(kid) ?? null;
  }

  private refresh(): Promise<void> {
    this.inFlight ??= this.fetchKeys().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async fetchKeys(): Promise<void> {
    this.fetchedAt = Date.now();
    try {
      const response = await fetch(GOOGLE_JWKS_URL, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const body = (await response.json()) as { keys?: GoogleJwk[] };
      const next = new Map<string, GoogleJwk>();
      for (const key of body.keys ?? []) {
        if (key?.kid) next.set(key.kid, key);
      }
      if (next.size === 0) throw new Error('no keys');
      this.keys = next;
      const maxAge = /max-age=(\d+)/.exec(
        response.headers.get('cache-control') ?? '',
      );
      const ttl = maxAge ? Number(maxAge[1]) * 1000 : DEFAULT_JWKS_TTL_MS;
      this.expiresAt = Date.now() + Math.max(ttl, 60_000);
    } catch (error) {
      this.logger.error(
        `Could not load Google signing keys: ${error instanceof Error ? error.message : String(error)}`,
      );
      // Keep serving stale keys if we have any; otherwise fail closed.
      if (this.keys.size === 0) {
        throw new ServiceUnavailableException(
          'Google sign-in is temporarily unavailable',
        );
      }
      this.expiresAt = Date.now() + 60_000;
    }
  }
}
