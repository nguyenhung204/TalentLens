import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { JwtPayload } from './interfaces/index';

const ACCESS_EXPIRY_ENV = 'JWT_ACCESS_EXPIRY_SECONDS';
const DEFAULT_ACCESS_EXPIRY_SECONDS = 900; // 15 minutes

/**
 * Env values arrive as strings; `now + "900"` would concatenate into an
 * effectively non-expiring `exp`. Coerce to a number and refuse to boot on
 * anything that is not a positive finite number of seconds.
 */
export function parseAccessExpirySeconds(
  raw: string | number | undefined,
): number {
  if (raw === undefined || raw === '') return DEFAULT_ACCESS_EXPIRY_SECONDS;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(
      `${ACCESS_EXPIRY_ENV} must be a positive number of seconds (got "${String(raw)}")`,
    );
  }
  return Math.floor(seconds);
}

@Injectable()
export class JwtService {
  private readonly privateKey: string;
  private readonly publicKey: string;
  private readonly accessExpirySeconds: number;
  private readonly algorithm = 'RS256';

  constructor(private readonly configService: ConfigService) {
    const privateKey = this.readKey('JWT_PRIVATE_KEY_PATH', 'JWT_PRIVATE_KEY');
    const publicKey = this.readKey('JWT_PUBLIC_KEY_PATH', 'JWT_PUBLIC_KEY');
    if (privateKey && publicKey) {
      this.privateKey = privateKey;
      this.publicKey = publicKey;
    } else if (privateKey || publicKey) {
      // Half a pair would sign with one key and verify with another (or an
      // ephemeral one), silently rejecting every token.
      throw new Error(
        'RS256 key pair is incomplete: configure both JWT_PRIVATE_KEY(_PATH) and JWT_PUBLIC_KEY(_PATH), or neither',
      );
    } else {
      // Development only: assertStartupSecrets refuses production without keys.
      const generated = this.generateKeyPair();
      this.privateKey = generated.privateKey;
      this.publicKey = generated.publicKey;
    }

    this.accessExpirySeconds = parseAccessExpirySeconds(
      this.configService.get<string | number>(ACCESS_EXPIRY_ENV),
    );
  }

  /**
   * An explicitly set *_PATH must point at a file: a wrong mount is a
   * configuration error, never a reason to fall back to another key source.
   */
  private readKey(pathKey: string, inlineKey: string): string {
    const keyPath = this.configService.get<string>(pathKey, '').trim();
    if (keyPath) {
      if (!fs.existsSync(keyPath)) {
        throw new Error(`${pathKey} points to a missing file`);
      }
      return fs.readFileSync(keyPath, 'utf8');
    }
    return this.configService.get<string>(inlineKey, '');
  }

  sign(payload: JwtPayload, expirySeconds?: number): string {
    const nowMs = Date.now();
    const now = Math.floor(nowMs / 1000);
    const ttl = expirySeconds ?? this.accessExpirySeconds;
    const tokenPayload = {
      ...payload,
      iat: now,
      // Millisecond issue time: session revocation compares it with the
      // `auth:revoked_at:<sub>` marker (second precision is too coarse).
      iat_ms: nowMs,
      exp: now + ttl,
    };

    const header = { alg: this.algorithm, typ: 'JWT' };
    const encodedHeader = this.base64UrlEncode(JSON.stringify(header));
    const encodedPayload = this.base64UrlEncode(JSON.stringify(tokenPayload));

    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = crypto
      .createSign('RSA-SHA256')
      .update(signingInput)
      .sign(this.privateKey);
    const encodedSignature = this.bufferToBase64Url(signature);

    return `${signingInput}.${encodedSignature}`;
  }

  verify(token: string): JwtPayload | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) {
        return null;
      }

      const [encodedHeader, encodedPayload, encodedSignature] = parts;

      // Verify signature
      const signingInput = `${encodedHeader}.${encodedPayload}`;
      const signature = this.base64UrlToBuffer(encodedSignature);
      const isValid = crypto
        .createVerify('RSA-SHA256')
        .update(signingInput)
        .verify(this.publicKey, signature);

      if (!isValid) {
        return null;
      }

      // Decode and validate payload
      const payload = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf8'),
      ) as JwtPayload;

      // Check expiration
      if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
        return null;
      }

      return payload;
    } catch {
      return null;
    }
  }

  getPublicKey(): string {
    return this.publicKey;
  }

  /** Lifetime of a freshly signed access token — used for the cookie max-age. */
  get accessTtlSeconds(): number {
    return this.accessExpirySeconds;
  }

  private base64UrlEncode(str: string): string {
    return Buffer.from(str, 'utf8').toString('base64url');
  }

  private bufferToBase64Url(buffer: Buffer): string {
    return buffer.toString('base64url');
  }

  private base64UrlToBuffer(str: string): Buffer {
    return Buffer.from(str, 'base64url');
  }

  private generateKeyPair(): { privateKey: string; publicKey: string } {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    return { privateKey, publicKey };
  }
}
